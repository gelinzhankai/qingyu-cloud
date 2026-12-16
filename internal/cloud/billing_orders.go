package cloud

import (
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

var billingRequestID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

type billingOrder struct {
	ID            string      `json:"id"`
	Plan          billingPlan `json:"plan"`
	Kind          string      `json:"kind"`
	Status        string      `json:"status"`
	CreatedAt     int64       `json:"createdAt"`
	UpdatedAt     int64       `json:"updatedAt"`
	Note          string      `json:"note"`
	userID, email string
}

const billingOrderQuery = `
	SELECT o.id,o.user_id,u.email,o.kind,o.status,o.created_at,o.updated_at,o.note,
		o.plan_id,o.plan_name,o.gb,o.price_fen,o.plan_version
	FROM billing_orders o JOIN users u ON u.id=o.user_id `

func scanBillingOrder(row interface{ Scan(...any) error }) (billingOrder, error) {
	var o billingOrder
	// The snapshot was necessarily active at the time of application.
	o.Plan.Active = true
	err := row.Scan(&o.ID, &o.userID, &o.email, &o.Kind, &o.Status, &o.CreatedAt, &o.UpdatedAt, &o.Note,
		&o.Plan.ID, &o.Plan.Name, &o.Plan.GB, &o.Plan.PriceFen, &o.Plan.Version)
	return o, err
}

func (a *App) customerOrders(w http.ResponseWriter, r *http.Request, actor Actor) {
	a.listOrders(w, r, actor.ID, false)
}

func (a *App) operatorOrders(w http.ResponseWriter, r *http.Request, actor Actor) {
	a.listOrders(w, r, actor.ID, true)
}

func (a *App) listOrders(w http.ResponseWriter, r *http.Request, userID string, operator bool) {
	const pageSize = 100
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil || len(params["before"]) > 1 {
		fail(w, 400, "invalid_cursor", "分页位置无效，请刷新订单列表")
		return
	}
	query := billingOrderQuery
	args := []any{}
	var filters []string
	scope := "billing-customer-orders\x00" + userID
	if operator {
		scope = "billing-operator-orders\x00" + userID
	} else {
		filters = append(filters, "o.user_id=?")
		args = append(args, userID)
	}
	if cursor := params.Get("before"); cursor != "" {
		lastID, err := unseal(a.key, cursor, scope)
		if err != nil {
			fail(w, 400, "invalid_cursor", "分页位置无效，请刷新订单列表")
			return
		}
		// The immutable order ID anchors both sort keys. Inserts and status
		// changes between requests cannot shift older orders onto another page.
		filters = append(filters, `(o.created_at,o.rowid)<(SELECT created_at,rowid FROM billing_orders WHERE id=?)`)
		args = append(args, lastID)
	}
	if len(filters) > 0 {
		query += " WHERE " + strings.Join(filters, " AND ")
	}
	query += " ORDER BY o.created_at DESC, o.rowid DESC LIMIT ?"
	rows, err := a.db.QueryContext(r.Context(), query, append(args, pageSize+1)...)
	if err != nil {
		internalError(w)
		return
	}
	defer rows.Close()
	orders := make([]any, 0, pageSize)
	var lastID, cursor string
	for rows.Next() {
		if len(orders) == pageSize {
			cursor, err = seal(a.key, lastID, scope)
			if err != nil {
				internalError(w)
				return
			}
			break
		}
		o, err := scanBillingOrder(rows)
		if err != nil {
			internalError(w)
			return
		}
		lastID = o.ID
		if operator {
			orders = append(orders, struct {
				billingOrder
				UserID string `json:"userId"`
				Email  string `json:"email"`
			}{o, o.userID, o.email})
		} else {
			orders = append(orders, o)
		}
	}
	if rows.Close() != nil || rows.Err() != nil {
		internalError(w)
		return
	}
	send(w, 200, map[string]any{"orders": orders, "nextCursor": cursor})
}

func (a *App) createOrder(w http.ResponseWriter, r *http.Request, actor Actor) {
	if actor.Role != "user" {
		fail(w, 403, "customer_required", "请使用普通账户申请套餐")
		return
	}
	var in struct {
		PlanID    string `json:"planId"`
		Version   int    `json:"version"`
		RequestID string `json:"requestId"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.RequestID = strings.ToLower(in.RequestID)
	if !billingRequestID.MatchString(in.RequestID) || in.PlanID == "" || in.Version < 1 {
		fail(w, 400, "invalid_order", "请检查申请的套餐与版本")
		return
	}
	a.billingTransaction(w, r, func(tx *sql.Tx, now int64) (any, error) {
		// A lost response may be retried after a price change or a completed review.
		existing, err := scanBillingOrder(tx.QueryRow(billingOrderQuery+"WHERE o.user_id=? AND o.request_id=?", actor.ID, in.RequestID))
		if err == nil {
			if existing.Plan.ID != in.PlanID || existing.Plan.Version != in.Version {
				return nil, billingError{409, "request_reused", "申请编号已使用，请重新确认套餐"}
			}
			return map[string]any{"order": existing}, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		var open bool
		err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM billing_orders WHERE user_id=? AND status IN ('pending','approved'))`, actor.ID).Scan(&open)
		if err != nil {
			return nil, err
		}
		if open {
			return nil, billingError{409, "open_order", "已有申请正在处理，请先查看订单记录"}
		}
		p := billingPlan{ID: in.PlanID, Version: in.Version, Active: true}
		err = tx.QueryRow(`SELECT name,gb,price_fen FROM billing_plans WHERE id=? AND version=? AND active=1`, p.ID, p.Version).
			Scan(&p.Name, &p.GB, &p.PriceFen)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, billingPlanChanged
		}
		if err != nil {
			return nil, err
		}
		kind := "new"
		var lastPlan string
		err = tx.QueryRow(`SELECT o.plan_id FROM billing_periods p JOIN billing_orders o ON p.order_id=o.id
			WHERE p.user_id=? AND p.end_at>? ORDER BY p.end_at DESC LIMIT 1`, actor.ID, now).Scan(&lastPlan)
		if err == nil {
			kind = "change"
			if lastPlan == p.ID {
				kind = "renew"
			}
		} else if !errors.Is(err, sql.ErrNoRows) {
			return nil, err
		}
		o := billingOrder{ID: newID(), Plan: p, Kind: kind, Status: "pending", CreatedAt: now, UpdatedAt: now}
		err = billingWriteOne(tx, `INSERT INTO billing_orders
			(id,user_id,request_id,plan_id,plan_name,gb,price_fen,plan_version,kind,status,created_at,updated_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, o.ID, actor.ID, in.RequestID, p.ID, p.Name, p.GB, p.PriceFen, p.Version, o.Kind, o.Status, now, now)
		if err != nil {
			return nil, err
		}
		return map[string]any{"order": o}, audit(tx, now, actor.ID, "order.create", o.ID)
	})
}

func (a *App) cancelOrder(w http.ResponseWriter, r *http.Request, actor Actor) {
	if !decode(w, r, &struct{}{}) {
		return
	}
	a.changeOrder(w, r, actor, "pending", "cancelled", "", "order.cancel")
}

func (a *App) reviewOrder(w http.ResponseWriter, r *http.Request, actor Actor) {
	var in struct {
		Decision string `json:"decision"`
		Note     string `json:"note"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Note = strings.TrimSpace(in.Note)
	if utf8.RuneCountInString(in.Note) > 500 || strings.ContainsRune(in.Note, '\x00') {
		fail(w, 400, "invalid_note", "审核说明请控制在 500 字以内")
		return
	}
	switch in.Decision {
	case "approve":
		a.changeOrder(w, r, actor, "pending", "approved", in.Note, "order.approve")
	case "reject":
		a.changeOrder(w, r, actor, "pending", "rejected", in.Note, "order.reject")
	case "return":
		if !cleanText(in.Note, 2, 500) {
			fail(w, 400, "invalid_note", "请填写 2 至 500 字退回原因")
			return
		}
		a.changeOrder(w, r, actor, "approved", "rejected", in.Note, "order.return")
	default:
		fail(w, 400, "invalid_review", "请选择通过或拒绝")
	}
}

func (a *App) changeOrder(w http.ResponseWriter, r *http.Request, actor Actor, prior, status, note, action string) {
	a.billingTransaction(w, r, func(tx *sql.Tx, now int64) (any, error) {
		o, err := scanBillingOrder(tx.QueryRow(billingOrderQuery+"WHERE o.id=?", r.PathValue("id")))
		if errors.Is(err, sql.ErrNoRows) {
			return nil, billingOrderMissing
		}
		if err != nil {
			return nil, err
		}
		if status == "cancelled" && o.userID != actor.ID {
			return nil, billingOrderMissing
		}
		if o.Status != prior {
			return nil, billingOrderChanged
		}
		if err := transitionBillingOrder(tx, o.ID, prior, status, note, now); err != nil {
			return nil, err
		}
		o.Status, o.Note, o.UpdatedAt = status, note, now
		return map[string]any{"order": o}, audit(tx, now, actor.ID, action, o.ID)
	})
}

func transitionBillingOrder(tx *sql.Tx, id, prior, status, note string, now int64) error {
	return billingWriteOne(tx, `UPDATE billing_orders SET status=?,note=?,updated_at=? WHERE id=? AND status=?`,
		status, note, now, id, prior)
}

// Refuse to acknowledge a partially executed command, even if SQLite
// suppressed a write without returning a database error.
func billingWriteOne(tx *sql.Tx, query string, args ...any) error {
	result, err := tx.Exec(query, args...)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return billingOrderChanged
	}
	return nil
}
