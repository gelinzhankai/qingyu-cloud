package cloud

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type statusRecord struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Status    string `json:"status"`
	Detail    string `json:"detail"`
	CheckedAt int64  `json:"checkedAt"`
}
type serviceInfo struct {
	Notice  string         `json:"notice"`
	Version int64          `json:"version"`
	Lines   []statusRecord `json:"lines"`
	Apps    []statusRecord `json:"apps"`
}

func cleanText(s string, min, max int) bool {
	n := utf8.RuneCountInString(s)
	if n < min || n > max || !utf8.ValidString(s) {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) && r != '\n' && r != '\r' && r != '\t' {
			return false
		}
	}
	return true
}

func readInfo(tx *sql.Tx, now int64, public bool) (serviceInfo, error) {
	data := serviceInfo{}
	if err := tx.QueryRow("SELECT notice,version FROM public_status WHERE singleton=1").Scan(&data.Notice, &data.Version); err != nil {
		return data, err
	}
	rows, err := tx.Query("SELECT id,category,name,status,detail,checked_at FROM service_status ORDER BY rowid")
	if err != nil {
		return data, err
	}
	defer rows.Close()
	for rows.Next() {
		var result statusRecord
		var kind string
		if err = rows.Scan(&result.ID, &kind, &result.Name, &result.Status, &result.Detail, &result.CheckedAt); err != nil {
			return data, err
		}
		ttl := int64(86400)
		if kind == "app" {
			ttl *= 7
		}
		if public && (result.CheckedAt <= 0 || result.CheckedAt > now || now-result.CheckedAt >= ttl) {
			result.Status = "unknown"
			result.Detail = ""
		}
		if kind == "app" {
			data.Apps = append(data.Apps, result)
		} else {
			data.Lines = append(data.Lines, result)
		}
	}
	return data, rows.Err()
}

func (a *App) getInfo(w http.ResponseWriter, public bool) {
	tx, err := a.db.Begin()
	if err != nil {
		internalError(w)
		return
	}
	defer tx.Rollback()
	info, err := readInfo(tx, a.now().Unix(), public)
	if err != nil {
		internalError(w)
		return
	}
	if err = tx.Commit(); err != nil {
		internalError(w)
		return
	}
	send(w, 200, info)
}

// Before the store is opened, line is nil. Only the store knows which
// category an ID belongs to. The status vocabulary and text rules are shared.
func validStatusFields(status, detail string, line *bool) bool {
	if !cleanText(detail, 0, 160) || (detail == "" && status != "unknown") {
		return false
	}
	switch status {
	case "unknown":
		return true
	case "ok", "maintenance", "issue":
		return line == nil || *line
	case "routed", "reachable":
		return line == nil || !*line
	default:
		return false
	}
}

func validateStatuses(next, previous []statusRecord, line bool, at int64) bool {
	if len(next) != len(previous) {
		return false
	}
	for i, old := range previous {
		row := &next[i]
		if row.ID != old.ID || row.Name != old.Name {
			return false
		}
		row.Detail = strings.TrimSpace(row.Detail)
		if !validStatusFields(row.Status, row.Detail, &line) {
			return false
		}
		if row.Status != old.Status || row.CheckedAt == -1 {
			row.CheckedAt = at
		} else {
			row.CheckedAt = old.CheckedAt
		}
	}
	return true
}

func (a *App) saveInfo(w http.ResponseWriter, r *http.Request, u Actor) {
	var next serviceInfo
	if !decode(w, r, &next) {
		return
	}
	next.Notice = strings.TrimSpace(next.Notice)
	if !cleanText(next.Notice, 0, 500) {
		fail(w, 400, "notice", "公告不能超过 500 字")
		return
	}
	now := a.now().Unix()
	tx, e := a.db.BeginTx(r.Context(), nil)
	if e != nil {
		internalError(w)
		return
	}
	defer tx.Rollback()
	old, e := readInfo(tx, now, false)
	if e != nil {
		internalError(w)
		return
	}
	if next.Version != old.Version {
		fail(w, 409, "stale_info", "信息已更新，请刷新后重试")
		return
	}
	if !validateStatuses(next.Apps, old.Apps, false, now) || !validateStatuses(next.Lines, old.Lines, true, now) {
		fail(w, 400, "status", "请检查应用和线路状态，已检查的项目需填写 1 至 160 字说明")
		return
	}
	for _, group := range [][]statusRecord{next.Apps, next.Lines} {
		for _, v := range group {
			if _, e = tx.Exec("UPDATE service_status SET status=?,detail=?,checked_at=? WHERE id=?", v.Status, v.Detail, v.CheckedAt, v.ID); e != nil {
				internalError(w)
				return
			}
		}
	}
	next.Version++
	if _, e = tx.Exec("UPDATE public_status SET notice=?,version=? WHERE singleton=1", next.Notice, next.Version); e != nil {
		internalError(w)
		return
	}
	if audit(tx, now, u.ID, "info.update", "public") != nil || tx.Commit() != nil {
		internalError(w)
		return
	}
	send(w, 200, next)
}

var errObservation = errors.New("invalid observation")

// Observation represents one result observed by the private monitoring command.
// Stale results cannot overwrite an operator's more recent observation.
type Observation struct {
	ID        string `json:"id"`
	Status    string `json:"status"`
	Detail    string `json:"detail"`
	CheckedAt int64  `json:"checkedAt"`
}

// Timely checks the observation window both before opening a store and at commit.
func (v Observation) Timely(now int64) bool {
	return v.CheckedAt > 0 && v.CheckedAt <= now+5 && now-v.CheckedAt <= int64((7*24*time.Hour)/time.Second)
}

// ValidInput checks everything that does not depend on the stored ID.
func (v Observation) ValidInput(now int64) bool {
	return strings.TrimSpace(v.ID) != "" && v.Timely(now) &&
		validStatusFields(v.Status, strings.TrimSpace(v.Detail), nil)
}

func (a *App) RecordChecks(checks []Observation) error {
	tx, e := a.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	now := a.now().Unix()
	for _, v := range checks {
		var name, kind string
		if e = tx.QueryRow("SELECT name,category FROM service_status WHERE id=?", v.ID).Scan(&name, &kind); e != nil {
			return e
		}
		next := []statusRecord{{ID: v.ID, Name: name, Status: v.Status, Detail: v.Detail}}
		old := []statusRecord{{ID: v.ID, Name: name}}
		if !v.Timely(now) || !validateStatuses(next, old, kind == "line", v.CheckedAt) {
			return errObservation
		}
		if _, e = tx.Exec("UPDATE service_status SET status=?,detail=?,checked_at=? WHERE id=? AND checked_at<?", v.Status, next[0].Detail, v.CheckedAt, v.ID, v.CheckedAt); e != nil {
			return e
		}
	}
	if _, e = tx.Exec("UPDATE public_status SET version=version+1 WHERE singleton=1"); e != nil {
		return e
	}
	if e = audit(tx, now, "system", "info.check", "public"); e != nil {
		return e
	}
	return tx.Commit()
}
