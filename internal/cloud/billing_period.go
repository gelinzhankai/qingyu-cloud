package cloud

import (
	"database/sql"
	"errors"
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
	managed   bool
}

type billingSubscription struct {
	Status         string          `json:"status"`
	Current        *billingPeriod  `json:"current"`
	Periods        []billingPeriod `json:"periods"`
	ExpiresAt      int64           `json:"expiresAt"`
	UsedBytes      *int64          `json:"usedBytes"`
	SyncedAt       int64           `json:"syncedAt"`
	CanAccess      bool            `json:"canAccess"`
	Disabled       bool            `json:"disabled,omitempty"`
	MeterExpiresAt int64           `json:"meterExpiresAt,omitempty"`
}

// A missing reading is distinct from a verified reading of zero. A valid usage
// sample alone does not grant access until the credential is also verified.
func readBillingPeriods(tx *sql.Tx, userID string, now int64) (billingSubscription, error) {
	s := billingSubscription{Status: "none", Periods: []billingPeriod{}}
	rows, err := tx.Query(`SELECT p.order_id,p.profile_id,p.start_at,p.end_at,
		o.plan_id,o.plan_name,o.gb,o.price_fen,o.plan_version,u.used_bytes,u.observed_at,
		m.profile_id IS NOT NULL,m.disabled_at IS NOT NULL
		FROM billing_periods p JOIN billing_orders o ON o.id=p.order_id
		LEFT JOIN billing_usage u ON u.order_id=p.order_id
		LEFT JOIN billing_managed_profiles m ON m.order_id=p.order_id
		WHERE p.user_id=? AND o.status='delivered' ORDER BY p.start_at`, userID)
	if err != nil {
		return s, err
	}
	defer rows.Close()
	for rows.Next() {
		var p billingPeriod
		p.Plan.Active = true
		var used, at sql.NullInt64
		var disabled bool
		err := rows.Scan(&p.OrderID, &p.profileID, &p.StartAt, &p.EndAt,
			&p.Plan.ID, &p.Plan.Name, &p.Plan.GB, &p.Plan.PriceFen, &p.Plan.Version, &used, &at, &p.managed, &disabled)
		if err != nil {
			return s, err
		}
		s.Periods = append(s.Periods, p)
		s.ExpiresAt = p.EndAt
		if now < p.StartAt || now >= p.EndAt {
			continue
		}
		s.Current = &p
		s.Disabled = disabled
		s.Status = "pending_sync"
		if !used.Valid || !at.Valid || at.Int64 < p.StartAt || at.Int64 > now {
			continue
		}
		s.UsedBytes = &used.Int64
		s.SyncedAt = at.Int64
		if p.managed && !disabled {
			// The feed accepts the sample through observed_at + 600, inclusive.
			s.MeterExpiresAt = min(p.EndAt, at.Int64+managedUsageWindow+1)
		}
		if used.Int64 >= int64(p.Plan.GB)<<30 {
			s.Status = "exhausted"
		}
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

// Check the credential against the serving process's configured host, which
// may have changed since delivery. Keep the links out of the status payload.
func (a *App) billingAccess(tx *sql.Tx, userID string, now int64) (billingSubscription, billingLinks, error) {
	s, err := readBillingPeriods(tx, userID, now)
	if err != nil || s.Current == nil || s.Disabled || s.UsedBytes == nil || s.Status == "exhausted" {
		return s, billingLinks{}, err
	}
	if s.Current.managed {
		grant, err := a.currentManaged(tx, userID, now)
		if errors.Is(err, sql.ErrNoRows) || errors.Is(err, errBillingProfile) {
			return s, billingLinks{}, nil
		}
		if err != nil {
			return s, billingLinks{}, err
		}
		s.Status, s.CanAccess = "active", true
		base := a.origin + "/feed/"
		return s, billingLinks{URL: base + grant.tokens.Raw, ClashURL: base + grant.tokens.Clash}, nil
	}
	if a.deliveryHost == "" {
		return s, billingLinks{}, nil
	}
	var encrypted string
	err = tx.QueryRow(`SELECT sealed_links FROM billing_profiles WHERE profile_id=? AND user_id=?`,
		s.Current.profileID, userID).Scan(&encrypted)
	if errors.Is(err, sql.ErrNoRows) {
		return s, billingLinks{}, nil
	}
	if err != nil {
		return s, billingLinks{}, err
	}
	links, err := a.openBillingLinks(encrypted, userID, s.Current.profileID)
	if errors.Is(err, errBillingProfile) {
		return s, billingLinks{}, nil
	}
	if err != nil {
		return s, billingLinks{}, err
	}
	s.Status = "active"
	s.CanAccess = true
	return s, links, nil
}

func (a *App) getSubscription(w http.ResponseWriter, r *http.Request, actor Actor) {
	a.billingTransaction(w, r, func(tx *sql.Tx, now int64) (any, error) {
		s, _, err := a.billingAccess(tx, actor.ID, now)
		return s, err
	})
}

func (a *App) getAccess(w http.ResponseWriter, r *http.Request, actor Actor) {
	if !decode(w, r, &struct{}{}) {
		return
	}
	a.billingTransaction(w, r, func(tx *sql.Tx, now int64) (any, error) {
		s, links, err := a.billingAccess(tx, actor.ID, now)
		if err != nil {
			return nil, err
		}
		if !s.CanAccess {
			return nil, billingError{403, "access_unavailable", "当前订阅尚不可用，请查看订阅状态"}
		}
		return links, audit(tx, now, actor.ID, "subscription.access", s.Current.OrderID)
	})
}
