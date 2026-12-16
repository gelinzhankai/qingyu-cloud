package cloud

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"
)

type message struct {
	Body      string `json:"body"`
	By        string `json:"by"`
	CreatedAt int64  `json:"createdAt"`
}
type ticket struct {
	ordinal   int64
	ID        string    `json:"id"`
	Email     string    `json:"email,omitempty"`
	Subject   string    `json:"subject"`
	Status    string    `json:"status"`
	CreatedAt int64     `json:"createdAt"`
	UpdatedAt int64     `json:"updatedAt"`
	Messages  []message `json:"messages"`
}

// The owner predicate also applies to the message join. Do not fetch by ID
// alone and decide whether to serialize a ticket afterwards.
func readTickets(tx *sql.Tx, userID, id string, admin bool, beforeTime, beforeID int64) ([]ticket, error) {
	q := `WITH selection AS (
   SELECT t.id,t.subject,t.status,t.created_at,t.updated_at,t.rowid AS ordinal,
          CASE WHEN ? THEN u.email ELSE '' END email
   FROM tickets t JOIN users u ON t.user_id=u.id WHERE 1=1`
	params := []any{admin}
	if !admin {
		q += " AND t.user_id=?"
		params = append(params, userID)
	}
	if id != "" {
		q += " AND t.id=?"
		params = append(params, id)
	}
	if beforeID != 0 {
		q += " AND (t.updated_at,t.rowid)<(?,?)"
		params = append(params, beforeTime, beforeID)
	}
	q += ` ORDER BY t.updated_at DESC,t.rowid DESC LIMIT 101)
   SELECT s.ordinal,s.id,s.email,s.subject,s.status,s.created_at,s.updated_at,m.body,m.author,m.created_at
   FROM selection s JOIN messages m ON m.ticket_id=s.id
   ORDER BY s.updated_at DESC,s.ordinal DESC,m.id`
	rows, err := tx.Query(q, params...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tickets := make([]ticket, 0)
	for rows.Next() {
		var t ticket
		var m message
		if err = rows.Scan(&t.ordinal, &t.ID, &t.Email, &t.Subject, &t.Status, &t.CreatedAt, &t.UpdatedAt, &m.Body, &m.By, &m.CreatedAt); err != nil {
			return nil, err
		}
		if len(tickets) == 0 || tickets[len(tickets)-1].ID != t.ID {
			tickets = append(tickets, t)
		}
		last := &tickets[len(tickets)-1]
		last.Messages = append(last.Messages, m)
	}
	return tickets, rows.Err()
}

func (a *App) tickets(admin bool) privateHandler {
	return func(w http.ResponseWriter, r *http.Request, u Actor) {
		tx, err := a.db.BeginTx(r.Context(), nil)
		if err != nil {
			internalError(w)
			return
		}
		defer tx.Rollback()
		var beforeTime, beforeID int64
		scope := "tickets:" + u.ID + ":" + strconv.FormatBool(admin)
		if cursor := r.URL.Query().Get("before"); cursor != "" {
			value, err := unseal(a.key, cursor, scope)
			if err != nil {
				fail(w, 400, "cursor", "请刷新工单列表")
				return
			}
			if _, err = fmt.Sscanf(value, "%d:%d", &beforeTime, &beforeID); err != nil || beforeID <= 0 {
				fail(w, 400, "cursor", "请刷新工单列表")
				return
			}
		}
		results, e := readTickets(tx, u.ID, "", admin, beforeTime, beforeID)
		if e != nil || tx.Commit() != nil {
			internalError(w)
			return
		}
		next := ""
		if len(results) > 100 {
			last := results[99]
			results = results[:100]
			next, e = seal(a.key, fmt.Sprintf("%d:%d", last.UpdatedAt, last.ordinal), scope)
			if e != nil {
				internalError(w)
				return
			}
		}
		send(w, 200, map[string]any{"tickets": results, "nextCursor": next})
	}
}

func (a *App) ticketAction(admin bool, action string) privateHandler {
	return func(w http.ResponseWriter, r *http.Request, u Actor) {
		if !admin && u.Role != "user" {
			fail(w, 403, "role", "请使用用户账号")
			return
		}
		id := r.PathValue("id")
		var subject, body string
		switch action {
		case "create":
			var req struct{ Subject, Body string }
			if !decode(w, r, &req) {
				return
			}
			subject = strings.TrimSpace(req.Subject)
			body = strings.TrimSpace(req.Body)
			if !cleanText(subject, 2, 60) {
				fail(w, 400, "subject", "主题请填写 2 至 60 字")
				return
			}
			id = newID()
		case "reply":
			var req struct{ Body string }
			if !decode(w, r, &req) {
				return
			}
			body = strings.TrimSpace(req.Body)
		case "close":
			if !decode(w, r, &struct{}{}) {
				return
			}
		default:
			internalError(w)
			return
		}
		if action != "close" && !cleanText(body, 2, 2000) {
			fail(w, 400, "body", "正文请填写 2 至 2000 字")
			return
		}
		if (!admin && action == "create" && !a.allowed("create:"+u.ID, 10, time.Hour)) ||
			(!admin && !a.allowed("ticket:"+u.ID, 25, 5*time.Minute)) {
			fail(w, 429, "too_many", "提交较频繁，请稍后重试")
			return
		}
		tx, err := a.db.BeginTx(r.Context(), nil)
		if err != nil {
			internalError(w)
			return
		}
		defer tx.Rollback()
		now := a.now().Unix()
		if action == "create" {
			_, err = tx.Exec("INSERT INTO tickets(id,user_id,subject,status,created_at,updated_at) VALUES(?,?,?,'open',?,?)", id, u.ID, subject, now, now)
		} else {
			var status string
			var count int
			err = tx.QueryRow(`SELECT status,(SELECT count(*) FROM messages WHERE ticket_id=t.id) FROM tickets t WHERE id=? AND (? OR user_id=?)`, id, admin, u.ID).Scan(&status, &count)
			if errors.Is(err, sql.ErrNoRows) {
				fail(w, 404, "missing", "工单不存在")
				return
			}
			if err != nil {
				internalError(w)
				return
			}
			if status == "closed" {
				fail(w, 409, "closed", "工单已结束")
				return
			}
			if count >= 60 && action == "reply" {
				fail(w, 409, "too_long", "本工单已达到回复上限，请新建工单")
				return
			}
			status = "open"
			if admin {
				status = "answered"
			}
			if action == "close" {
				status = "closed"
			}
			_, err = tx.Exec("UPDATE tickets SET status=?,updated_at=? WHERE id=?", status, now, id)
		}
		if err != nil {
			internalError(w)
			return
		}
		if action != "close" {
			if _, err = tx.Exec("INSERT INTO messages(ticket_id,body,author,created_at) VALUES(?,?,?,?)", id, body, u.Role, now); err != nil {
				internalError(w)
				return
			}
		}
		if audit(tx, now, u.ID, "ticket."+action, id) != nil {
			internalError(w)
			return
		}
		result, e := readTickets(tx, u.ID, id, admin, 0, 0)
		if e != nil || len(result) != 1 || tx.Commit() != nil {
			internalError(w)
			return
		}
		send(w, 200, map[string]ticket{"ticket": result[0]})
	}
}
