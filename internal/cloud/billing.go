package cloud

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"
)

type billingPlan struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	GB       int    `json:"gb"`
	PriceFen int    `json:"priceFen"`
	Version  int    `json:"version"`
	Active   bool   `json:"active"`
}

func (a *App) billingRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/plans", func(w http.ResponseWriter, r *http.Request) {
		a.listPlans(w, r, false)
	})
	mux.HandleFunc("GET /api/admin/plans", a.admin(func(w http.ResponseWriter, r *http.Request, _ Actor) {
		a.listPlans(w, r, true)
	}))
	mux.HandleFunc("POST /api/admin/plans/{id}", a.admin(a.updatePlan))
	mux.HandleFunc("GET /api/orders", a.member(a.customerOrders))
	mux.HandleFunc("POST /api/orders", a.member(a.createOrder))
	mux.HandleFunc("POST /api/orders/{id}/cancel", a.member(a.cancelOrder))
	mux.HandleFunc("GET /api/subscription", a.member(a.getSubscription))
	mux.HandleFunc("POST /api/access", a.member(a.getAccess))
	mux.HandleFunc("GET /api/admin/orders", a.admin(a.operatorOrders))
	mux.HandleFunc("POST /api/admin/orders/{id}/review", a.admin(a.reviewOrder))
}

type billingError struct {
	status        int
	code, message string
}

func (e billingError) Error() string { return e.message }

var (
	billingPlanChanged  = billingError{409, "plan_changed", "套餐已更新或已下架，请刷新后重新确认"}
	billingOrderChanged = billingError{409, "order_changed", "申请状态已更新，请刷新后重试"}
	billingOrderMissing = billingError{404, "order_missing", "未找到此申请"}
)

// An immediate SQLite transaction serializes the read/check/write steps across
// both HTTP requests and the separate delivery process. Send only after commit.
func (a *App) billingTransaction(w http.ResponseWriter, r *http.Request, fn func(*sql.Tx, int64) (any, error)) {
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		internalError(w)
		return
	}
	defer tx.Rollback()
	value, err := fn(tx, a.now().Unix())
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		var problem billingError
		if errors.As(err, &problem) {
			fail(w, problem.status, problem.code, problem.message)
		} else {
			internalError(w)
		}
		return
	}
	send(w, 200, value)
}

func (a *App) listPlans(w http.ResponseWriter, r *http.Request, includeHidden bool) {
	rows, err := a.db.QueryContext(r.Context(), `
		SELECT id, name, gb, price_fen, version, active FROM billing_plans
		WHERE active=1 OR ? ORDER BY CASE id WHEN 'light' THEN 1 WHEN 'plus' THEN 2 ELSE 3 END`, includeHidden)
	if err != nil {
		internalError(w)
		return
	}
	defer rows.Close()
	plans := []billingPlan{}
	for rows.Next() {
		var p billingPlan
		if err := rows.Scan(&p.ID, &p.Name, &p.GB, &p.PriceFen, &p.Version, &p.Active); err != nil {
			internalError(w)
			return
		}
		plans = append(plans, p)
	}
	if rows.Err() != nil {
		internalError(w)
		return
	}
	send(w, 200, map[string]any{"plans": plans})
}

func (a *App) updatePlan(w http.ResponseWriter, r *http.Request, actor Actor) {
	var in struct {
		Name     string `json:"name"`
		GB       int    `json:"gb"`
		PriceFen *int   `json:"priceFen"`
		Version  int    `json:"version"`
		Active   *bool  `json:"active"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 24 || strings.IndexFunc(in.Name, unicode.IsControl) >= 0 ||
		in.GB < 1 || in.GB > 100000 || in.PriceFen == nil || *in.PriceFen < 0 || *in.PriceFen > 99999999 ||
		in.Version < 1 || in.Active == nil {
		fail(w, 400, "invalid_plan", "请检查套餐名称、额度、参考价和上架状态")
		return
	}
	a.billingTransaction(w, r, func(tx *sql.Tx, now int64) (any, error) {
		p := billingPlan{ID: r.PathValue("id"), Name: in.Name, GB: in.GB, PriceFen: *in.PriceFen, Active: *in.Active}
		err := tx.QueryRow(`UPDATE billing_plans SET name=?,gb=?,price_fen=?,active=?,version=version+1
			WHERE id=? AND version=? RETURNING version`, p.Name, p.GB, p.PriceFen, p.Active, p.ID, in.Version).Scan(&p.Version)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, billingPlanChanged
		}
		if err != nil {
			return nil, err
		}
		return map[string]any{"plan": p}, audit(tx, now, actor.ID, "plan.update", p.ID)
	})
}
