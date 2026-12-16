package cloud

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"path"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

var (
	billingProfileID  = regexp.MustCompile(`^qy-[0-9a-f]{16,32}$`)
	errBillingProfile = errors.New("请核对新建配置的代号、归属及订阅地址")
	errBillingUsage   = errors.New("请核对本期配置、起始时间及用量读数")
)

type billingLinks struct {
	URL      string `json:"url"`
	ClashURL string `json:"clashUrl"`
}

// ValidProfileID is also used before opening the store for a local command.
func ValidProfileID(profileID string) bool { return billingProfileID.MatchString(profileID) }

// Never return URL parser errors: they include the original private URL.
func validBillingURL(host, raw string) bool {
	if len(raw) > 4096 || !utf8.ValidString(raw) || strings.Contains(raw, "\\") || strings.IndexFunc(raw, unicode.IsSpace) >= 0 {
		return false
	}
	u, err := url.Parse(raw)
	return err == nil && u.Scheme == "https" && u.User == nil && u.Hostname() != "" && strings.EqualFold(u.Host, host)
}

// ValidDeliveryLinks validates both URLs against the configured compatibility host.
func ValidDeliveryLinks(host, primary, clash string) bool {
	return validBillingURL(host, primary) && (clash == "" || validBillingURL(host, clash))
}

// Compare canonical destinations across both link types without storing
// plaintext. Only the encrypted original string is ever returned to the owner.
func (a *App) billingFingerprint(raw string) []byte {
	u, _ := url.Parse(raw) // Already validated by ValidDeliveryLinks.
	u.Host = strings.ToLower(u.Host)
	u.Fragment, u.RawFragment, u.RawPath = "", "", ""
	u.Path = path.Clean("/" + u.Path)
	u.ForceQuery = false
	if q, err := url.ParseQuery(u.RawQuery); err == nil {
		u.RawQuery = q.Encode()
	}
	h := hmac.New(sha256.New, a.key[:])
	h.Write([]byte("billing-link\x00" + u.String()))
	return h.Sum(nil)
}

func billingLinkScope(userID, profileID string) string {
	return "billing-links\x00" + userID + "\x00" + profileID
}

func (a *App) openBillingLinks(encrypted, userID, profileID string) (billingLinks, error) {
	s, err := unseal(a.key, encrypted, billingLinkScope(userID, profileID))
	var links billingLinks
	if err != nil || json.Unmarshal([]byte(s), &links) != nil || !ValidDeliveryLinks(a.deliveryHost, links.URL, links.ClashURL) {
		return billingLinks{}, errBillingProfile
	}
	return links, nil
}

func (a *App) bindBillingProfile(tx *sql.Tx, userID, profileID string, links billingLinks) error {
	var owner, encrypted string
	err := tx.QueryRow(`SELECT user_id,sealed_links FROM billing_profiles WHERE profile_id=?`, profileID).Scan(&owner, &encrypted)
	if err == nil {
		if owner != userID {
			return errBillingProfile
		}
		prior, err := a.openBillingLinks(encrypted, userID, profileID)
		if err != nil || prior != links {
			return errBillingProfile
		}
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	raw, err := json.Marshal(links)
	if err != nil {
		return errBillingProfile
	}
	encrypted, err = seal(a.key, string(raw), billingLinkScope(userID, profileID))
	if err != nil {
		return errBillingProfile
	}
	if err = billingWriteOne(tx, `INSERT INTO billing_profiles(profile_id,user_id,sealed_links) VALUES(?,?,?)`, profileID, userID, encrypted); err != nil {
		return err
	}
	var prior []byte
	for _, link := range []string{links.URL, links.ClashURL} {
		if link == "" {
			continue
		}
		fingerprint := a.billingFingerprint(link)
		if bytes.Equal(prior, fingerprint) {
			continue
		}
		prior = fingerprint
		if err := claimBillingFingerprint(tx, profileID, fingerprint); err != nil {
			return err
		}
	}
	return nil
}

func claimBillingFingerprint(tx *sql.Tx, profileID string, fingerprint []byte) error {
	var assigned string
	err := tx.QueryRow(`INSERT INTO billing_link_owners(fingerprint,profile_id) VALUES(?,?)
		ON CONFLICT(fingerprint) DO NOTHING RETURNING profile_id`, fingerprint, profileID).Scan(&assigned)
	if errors.Is(err, sql.ErrNoRows) {
		return errBillingProfile
	}
	return err
}

// DeliveryPreview contains only the fields needed for the restricted operator
// command. New activations have no existing profile to reuse.
type DeliveryPreview struct {
	OrderID      string `json:"orderId"`
	StartAt      int64  `json:"startAt"`
	EndAt        int64  `json:"endAt"`
	GB           int    `json:"gb"`
	ReuseProfile bool   `json:"reuseProfile"`
	ProfileID    string `json:"profileId,omitempty"`
}

type billingDelivery struct {
	DeliveryPreview
	userID, note string
	anchor       int64
}

// Both the read-only preview and the committing transaction use one snapshot
// of the agreed order and the last paid period, including already queued ones.
func billingDeliveryFor(q storeReader, orderID string, now int64) (billingDelivery, error) {
	var d billingDelivery
	var status string
	err := q.QueryRow(`SELECT o.id,o.user_id,o.note,o.status,o.gb,
		CASE WHEN m.profile_id IS NULL THEN COALESCE(p.profile_id,'') ELSE '' END,
		COALESCE(p.anchor_at,?),COALESCE(p.end_at,?)
		FROM billing_orders o LEFT JOIN billing_periods p ON p.user_id=o.user_id AND p.end_at>?
		LEFT JOIN billing_managed_profiles m ON m.order_id=p.order_id
		WHERE o.id=? ORDER BY p.end_at DESC LIMIT 1`, now, now, now, orderID).
		Scan(&d.OrderID, &d.userID, &d.note, &status, &d.GB, &d.ProfileID, &d.anchor, &d.StartAt)
	if errors.Is(err, sql.ErrNoRows) {
		return billingDelivery{}, billingOrderMissing
	}
	if err != nil {
		return billingDelivery{}, err
	}
	if status != "approved" {
		return billingDelivery{}, billingOrderChanged
	}
	d.ReuseProfile = d.ProfileID != ""
	d.EndAt = billingMonthEnd(d.anchor, d.StartAt)
	return d, nil
}

// DeliveryPreview does not reserve a period or activate a profile. In
// particular, a first term is anchored at the time of actual delivery.
func (a *App) DeliveryPreview(orderID string) (DeliveryPreview, error) {
	d, err := billingDeliveryFor(a.db, orderID, a.now().Unix())
	return d.DeliveryPreview, err
}

// Deliver accepts verified facts from the restricted operator command only.
// It never contacts a remote service or edits an existing profile.
func (a *App) Deliver(orderID, profileID, primary, clash string, gb int, expiresAt int64) error {
	links := billingLinks{URL: primary, ClashURL: clash}
	if !ValidProfileID(profileID) || !ValidDeliveryLinks(a.deliveryHost, primary, clash) {
		return errBillingProfile
	}
	return a.commitDelivery(orderID, profileID, gb, expiresAt, links, nil)
}

// Both delivery modes acquire the same lock and commit the exact same calendar,
// status and audit changes. A customer cannot mix independent and reused quotas.
func (a *App) commitDelivery(orderID, profileID string, gb int, expiresAt int64, links billingLinks, managed *managedPayload) error {
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := a.now().Unix()
	d, err := billingDeliveryFor(tx, orderID, now)
	if err != nil {
		return err
	}
	if d.GB != gb {
		return errors.New("核验额度与申请不符")
	}
	if d.ReuseProfile && d.ProfileID != profileID {
		return errBillingProfile
	}
	if expiresAt < d.EndAt-300 || expiresAt > d.EndAt+300 {
		return errors.New("核验到期时间与应交付账期不符")
	}
	var mixed bool
	err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM billing_periods p
		LEFT JOIN billing_managed_profiles m ON m.order_id=p.order_id
		WHERE p.user_id=? AND (m.profile_id IS NOT NULL)<>?)`, d.userID, managed != nil).Scan(&mixed)
	if err != nil {
		return err
	}
	if mixed {
		return errBillingProfile
	}
	if managed != nil {
		err = a.bindManagedProfile(tx, d, profileID, *managed)
	} else {
		err = a.bindBillingProfile(tx, d.userID, profileID, links)
	}
	if err != nil {
		return err
	}
	err = billingWriteOne(tx, `INSERT INTO billing_periods(order_id,user_id,profile_id,anchor_at,start_at,end_at)
		VALUES(?,?,?,?,?,?)`, d.OrderID, d.userID, profileID, d.anchor, d.StartAt, d.EndAt)
	if err != nil {
		return err
	}
	if managed != nil {
		if err := billingWriteOne(tx, `INSERT INTO billing_managed_profiles(profile_id,order_id) VALUES(?,?)`, profileID, orderID); err != nil {
			return err
		}
	}
	if err := transitionBillingOrder(tx, d.OrderID, "approved", "delivered", d.note, now); err != nil {
		return err
	}
	if err := audit(tx, now, "cli", "order.deliver", d.OrderID); err != nil {
		return err
	}
	return tx.Commit()
}

// CurrentPeriod lets the trusted operator recover the exact measurement window
// after a restart. Neither an exhausted quota nor missing usage changes it.
func (a *App) CurrentPeriod(profileID string) (startAt, endAt int64, err error) {
	if !ValidProfileID(profileID) {
		return 0, 0, errBillingProfile
	}
	now := a.now().Unix()
	err = a.db.QueryRow(`SELECT start_at,end_at FROM billing_periods WHERE profile_id=?
		AND start_at<=? AND end_at>? ORDER BY start_at DESC LIMIT 1`, profileID, now, now).Scan(&startAt, &endAt)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, errors.New("没有当前生效的账期")
	}
	if err != nil {
		return 0, 0, err
	}
	return startAt, endAt, nil
}

// SyncUsage records a cumulative byte counter scoped to one exact, current
// period. Observations from prior periods cannot reset the present counter.
func (a *App) SyncUsage(profileID string, startAt, usedBytes, observedAt int64) error {
	return a.recordUsage(context.Background(), meterSample{profile: profileID, start: startAt, used: usedBytes, at: observedAt}, false)
}

// DisableManagedWithUsage accepts the same evidence as a file-based stop.
// A later terminal sample may include traffic flushed after the initial stop.
func (a *App) DisableManagedWithUsage(profileID string, startAt, usedBytes, observedAt int64) error {
	return a.recordUsage(context.Background(), meterSample{profile: profileID, start: startAt, used: usedBytes, at: observedAt, disabled: true}, true)
}

// Validate against the current period under the store's immediate write lock.
// Only the ordinary usage command may submit historical or unmanaged samples.
func (a *App) recordUsage(ctx context.Context, s meterSample, managedOnly bool) error {
	if !ValidProfileID(s.profile) || s.start <= 0 || s.used < 0 || s.at < s.start {
		return errBillingUsage
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	now := a.now().Unix()
	if s.at > now || (managedOnly && !FreshMeterReading(s.at, now)) {
		return errBillingUsage
	}
	var orderID string
	var managed, disabled bool
	var previous, previousAt sql.NullInt64
	var gb int64
	err = tx.QueryRowContext(ctx, `SELECT p.order_id,m.profile_id IS NOT NULL,m.disabled_at IS NOT NULL,u.used_bytes,u.observed_at,o.gb
		FROM billing_periods p JOIN billing_orders o ON o.id=p.order_id
		LEFT JOIN billing_managed_profiles m ON m.order_id=p.order_id AND m.profile_id=p.profile_id
		LEFT JOIN billing_usage u ON u.order_id=p.order_id
		WHERE p.profile_id=? AND p.start_at=? AND p.end_at>? AND o.status='delivered'`,
		s.profile, s.start, now).Scan(&orderID, &managed, &disabled, &previous, &previousAt, &gb)
	if errors.Is(err, sql.ErrNoRows) {
		return errBillingUsage
	}
	if err != nil {
		return err
	}
	if managedOnly && !managed {
		return errBillingUsage
	}
	if disabled {
		if !managedOnly || !s.disabled {
			return errBillingUsage
		}
		if previous.Valid && previous.Int64 == s.used {
			if previousAt.Int64 == s.at {
				return nil
			}
			return errBillingUsage
		}
	}
	if previous.Valid && (previousAt.Int64 >= s.at || previous.Int64 > s.used) {
		return errBillingUsage
	}
	err = billingWriteOne(tx, `INSERT INTO billing_usage(order_id,used_bytes,observed_at) VALUES(?,?,?)
		ON CONFLICT(order_id) DO UPDATE SET used_bytes=excluded.used_bytes,observed_at=excluded.observed_at
		WHERE excluded.observed_at>billing_usage.observed_at AND excluded.used_bytes>=billing_usage.used_bytes`,
		orderID, s.used, s.at)
	if err != nil {
		return err
	}
	if disabled {
		// Corrections affect only usage. The original stop and its audit are final.
		return tx.Commit()
	}
	quota := gb << 30
	if s.disabled {
		if err := markManagedDisabled(tx, now, s.profile, orderID); err != nil {
			return err
		}
	} else if !managed || !previous.Valid || (previous.Int64 < quota && s.used >= quota) {
		if err := audit(tx, now, "cli", "usage.sync", orderID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
