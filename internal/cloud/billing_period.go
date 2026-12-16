package cloud

import (
	"database/sql"
	"net/http"
	"time"
)

var billingZone = time.FixedZone("UTC+8", 8*60*60)

func billingMonthEnd(anchor, start int64) int64 {
	first := time.Unix(anchor, 0).In(billingZone)
	y, m, _ := time.Unix(start, 0).In(billingZone).Date()
	// Clamp only this boundary. A short month must not move the original activation day.
	last := time.Date(y, m+2, 0, 0, 0, 0, 0, billingZone).Day()
	return time.Date(y, m+1, min(first.Day(), last), first.Hour(), first.Minute(), first.Second(), 0, billingZone).Unix()
}

type billingPeriod struct {
	OrderID   string      `json:"orderId"`
	Plan      billingPlan `json:"plan"`
	StartAt   int64       `json:"startAt"`
	EndAt     int64       `json:"endAt"`
	profileID string
}

type billingSubscription struct {
	Status    string          `json:"status"`
	Current   *billingPeriod  `json:"current"`
	Periods   []billingPeriod `json:"periods"`
	ExpiresAt int64           `json:"expiresAt"`
	UsedBytes *int64          `json:"usedBytes"`
	SyncedAt  int64           `json:"syncedAt"`
	CanAccess bool            `json:"canAccess"`
}

// Subscription display and credential access share the same period and usage
// decision. A missing reading is distinct from a verified reading of zero.
func readBillingSubscription(tx *sql.Tx, userID string, now int64) (billingSubscription, error) {
	s := billingSubscription{Status: "none", Periods: []billingPeriod{}}
	rows, err := tx.Query(`SELECT p.order_id,p.profile_id,p.start_at,p.end_at,
		o.plan_id,o.plan_name,o.gb,o.price_fen,o.plan_version,u.used_bytes,u.observed_at
		FROM billing_periods p JOIN billing_orders o ON o.id=p.order_id
		LEFT JOIN billing_usage u ON u.order_id=p.order_id
		WHERE p.user_id=? AND o.status='delivered' ORDER BY p.start_at`, userID)
	if err != nil {
		return s, err
	}
	defer rows.Close()
	for rows.Next() {
		var p billingPeriod
		p.Plan.Active = true
		var used, at sql.NullInt64
		err := rows.Scan(&p.OrderID, &p.profileID, &p.StartAt, &p.EndAt,
			&p.Plan.ID, &p.Plan.Name, &p.Plan.GB, &p.Plan.PriceFen, &p.Plan.Version, &used, &at)
		if err != nil {
			return s, err
		}
		s.Periods = append(s.Periods, p)
		s.ExpiresAt = p.EndAt
		if now < p.StartAt || now >= p.EndAt {
			continue
		}
		s.Current = &p
		s.Status = "pending_sync"
		if !used.Valid || !at.Valid || at.Int64 < p.StartAt || at.Int64 > now {
			continue
		}
		s.UsedBytes = &used.Int64
		s.SyncedAt = at.Int64
		if used.Int64 >= int64(p.Plan.GB)<<30 {
			s.Status = "exhausted"
			continue
		}
		s.Status = "active"
		s.CanAccess = true
	}
	if err := rows.Err(); err != nil {
		return s, err
	}
	if s.Current == nil {
		if s.ExpiresAt != 0 {
			s.Status = "expired"
		} else {
			var approved bool
			err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM billing_orders WHERE user_id=? AND status='approved')`, userID).Scan(&approved)
			if err != nil {
				return s, err
			}
			if approved {
				s.Status = "pending_sync"
			}
		}
	}
	return s, nil
}

func (a *App) getSubscription(w http.ResponseWriter, r *http.Request, actor Actor) {
	a.billingTransaction(w, r, func(tx *sql.Tx, now int64) (any, error) {
		return readBillingSubscription(tx, actor.ID, now)
	})
}

func (a *App) getAccess(w http.ResponseWriter, r *http.Request, actor Actor) {
	if !decode(w, r, &struct{}{}) {
		return
	}
	a.billingTransaction(w, r, func(tx *sql.Tx, now int64) (any, error) {
		s, err := readBillingSubscription(tx, actor.ID, now)
		if err != nil {
			return nil, err
		}
		if !s.CanAccess {
			return nil, billingError{403, "access_unavailable", "当前订阅尚不可用，请查看订阅状态"}
		}
		var encrypted string
		err = tx.QueryRow(`SELECT sealed_links FROM billing_profiles WHERE profile_id=? AND user_id=?`, s.Current.profileID, actor.ID).Scan(&encrypted)
		if err != nil {
			return nil, err
		}
		links, err := a.openBillingLinks(encrypted, actor.ID, s.Current.profileID)
		if err != nil {
			return nil, err
		}
		return links, audit(tx, now, actor.ID, "subscription.access", s.Current.OrderID)
	})
}
