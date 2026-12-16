package cloud

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const managedMaxBytes = 20 << 10
const managedUsageWindow = 600

var managedFeedPath = regexp.MustCompile(`^/feed/[0-9a-f]{64}$`)

type managedPayload struct {
	Raw, Clash []byte
}

type managedTokens struct {
	Raw, Clash string
}

// ValidManagedBody checks decoded adapter content independently of the store.
func ValidManagedBody(b []byte) bool {
	if len(b) == 0 || len(b) > managedMaxBytes {
		return false
	}
	content := bytes.TrimSpace(bytes.TrimPrefix(bytes.TrimSpace(b), []byte{0xef, 0xbb, 0xbf}))
	return len(content) > 0 && content[0] != '<'
}

// DeliverManaged consumes the trusted adapter's verified response bytes.
// It accepts no remote destination and never performs a network request.
func (a *App) DeliverManaged(orderID, profileID string, gb int, expiresAt int64, raw, clash []byte) error {
	if !ValidProfileID(profileID) || !ValidManagedBody(raw) || !ValidManagedBody(clash) {
		return errBillingProfile
	}
	return a.commitDelivery(orderID, profileID, gb, expiresAt, billingLinks{}, &managedPayload{Raw: raw, Clash: clash})
}

func managedTokenScope(userID string, anchor int64) string {
	return "managed-feed-v1\x00" + userID + "\x00" + strconv.FormatInt(anchor, 10)
}

func managedBodyScope(userID, profileID, orderID string) string {
	return "managed-body-v1\x00" + userID + "\x00" + profileID + "\x00" + orderID
}

func managedDigest(token string) []byte {
	sum := sha256.Sum256([]byte("managed-token-v1\x00" + token))
	return sum[:]
}

func (a *App) managedTokensFor(q storeReader, userID string, anchor int64) (managedTokens, error) {
	var rawHash, clashHash []byte
	var encrypted string
	err := q.QueryRow(`SELECT raw_hash,clash_hash,sealed_tokens FROM billing_managed_feeds
		WHERE user_id=? AND anchor_at=?`, userID, anchor).Scan(&rawHash, &clashHash, &encrypted)
	if err != nil {
		return managedTokens{}, err
	}
	return a.openManagedTokens(userID, anchor, encrypted, rawHash, clashHash)
}

func (a *App) openManagedTokens(userID string, anchor int64, encrypted string, rawHash, clashHash []byte) (managedTokens, error) {
	s, err := unseal(a.key, encrypted, managedTokenScope(userID, anchor))
	var tokens managedTokens
	if err != nil || json.Unmarshal([]byte(s), &tokens) != nil ||
		!bytes.Equal(managedDigest(tokens.Raw), rawHash) || !bytes.Equal(managedDigest(tokens.Clash), clashHash) {
		return managedTokens{}, errBillingProfile
	}
	return tokens, nil
}

func (a *App) bindManagedProfile(tx *sql.Tx, d billingDelivery, profileID string, content managedPayload) error {
	// Insert, never upsert: a historical profile cannot be claimed again, not
	// even by the original owner. The sealed column is bound to this order.
	b, err := json.Marshal(content)
	if err != nil {
		return errBillingProfile
	}
	encrypted, err := seal(a.key, string(b), managedBodyScope(d.userID, profileID, d.OrderID))
	if err != nil {
		return errBillingProfile
	}
	err = billingWriteOne(tx, `INSERT INTO billing_profiles(profile_id,user_id,sealed_links) VALUES(?,?,?)`, profileID, d.userID, encrypted)
	if err != nil {
		return err
	}
	// The adapter verifies upstream identity. Independently reject accidental
	// byte-for-byte reuse under a new alias, even between response formats.
	for _, body := range [][]byte{content.Raw, content.Clash} {
		h := hmac.New(sha256.New, a.key[:])
		h.Write([]byte("managed-response-v1\x00"))
		h.Write(body)
		if err := claimBillingFingerprint(tx, profileID, h.Sum(nil)); err != nil {
			return err
		}
	}
	if d.StartAt != d.anchor {
		_, err = a.managedTokensFor(tx, d.userID, d.anchor)
		return err
	}
	tokens := managedTokens{Raw: newID() + newID(), Clash: newID() + newID()}
	b, err = json.Marshal(tokens)
	if err != nil {
		return errBillingProfile
	}
	encrypted, err = seal(a.key, string(b), managedTokenScope(d.userID, d.anchor))
	if err != nil {
		return errBillingProfile
	}
	return billingWriteOne(tx, `INSERT INTO billing_managed_feeds(user_id,anchor_at,raw_hash,clash_hash,sealed_tokens)
		VALUES(?,?,?,?,?)`, d.userID, d.anchor, managedDigest(tokens.Raw), managedDigest(tokens.Clash), encrypted)
}

// DisableManaged is a permanent, idempotent stop for one isolated profile.
func (a *App) DisableManaged(profileID string) error {
	if !ValidProfileID(profileID) {
		return errBillingProfile
	}
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var orderID string
	var disabled bool
	err = tx.QueryRow(`SELECT order_id,disabled_at IS NOT NULL FROM billing_managed_profiles WHERE profile_id=?`, profileID).Scan(&orderID, &disabled)
	if errors.Is(err, sql.ErrNoRows) {
		return errBillingProfile
	}
	if err != nil {
		return err
	}
	if disabled {
		return nil
	}
	if err := markManagedDisabled(tx, a.now().Unix(), profileID, orderID); err != nil {
		return err
	}
	return tx.Commit()
}

func markManagedDisabled(tx *sql.Tx, now int64, profileID, orderID string) error {
	err := billingWriteOne(tx, `UPDATE billing_managed_profiles SET disabled_at=?
		WHERE profile_id=? AND order_id=? AND disabled_at IS NULL`, now, profileID, orderID)
	if err != nil {
		return err
	}
	return audit(tx, now, "cli", "subscription.disable", orderID)
}

type managedGrant struct {
	tokens                     managedTokens
	payload                    managedPayload
	used, total, end, observed int64
}

// Select the revocation flag, usage, period, token pair and encrypted content
// from a single database snapshot, including on anonymous feed requests.
func (a *App) currentManaged(q storeReader, userID string, now int64) (managedGrant, error) {
	var g managedGrant
	var orderID, profileID, encrypted, tokenPair string
	var rawHash, clashHash []byte
	var anchor int64
	err := q.QueryRow(`SELECT p.order_id,p.profile_id,p.anchor_at,p.end_at,b.sealed_links,u.used_bytes,o.gb*1073741824,
		u.observed_at,f.sealed_tokens,f.raw_hash,f.clash_hash
		FROM billing_periods p JOIN billing_orders o ON o.id=p.order_id
		JOIN billing_managed_profiles m ON m.order_id=p.order_id AND m.profile_id=p.profile_id
		JOIN billing_managed_feeds f ON f.user_id=p.user_id AND f.anchor_at=p.anchor_at
		JOIN billing_profiles b ON b.profile_id=p.profile_id AND b.user_id=p.user_id
		JOIN billing_usage u ON u.order_id=p.order_id
		WHERE p.user_id=? AND p.start_at<=? AND p.end_at>? AND o.status='delivered' AND m.disabled_at IS NULL
		AND u.observed_at>=p.start_at AND u.observed_at BETWEEN ? AND ?
		AND u.used_bytes<o.gb*1073741824`, userID, now, now, now-managedUsageWindow, now).
		Scan(&orderID, &profileID, &anchor, &g.end, &encrypted, &g.used, &g.total, &g.observed, &tokenPair, &rawHash, &clashHash)
	if err != nil {
		return managedGrant{}, err
	}
	g.tokens, err = a.openManagedTokens(userID, anchor, tokenPair, rawHash, clashHash)
	if err != nil {
		return managedGrant{}, err
	}
	s, err := unseal(a.key, encrypted, managedBodyScope(userID, profileID, orderID))
	if err != nil || json.Unmarshal([]byte(s), &g.payload) != nil || !ValidManagedBody(g.payload.Raw) || !ValidManagedBody(g.payload.Clash) {
		return managedGrant{}, errBillingProfile
	}
	return g, nil
}

// The guard dispatches feeds before ServeMux can normalize a bearer path
// into a redirect. All unavailable subscriptions have the same response.
func (a *App) serveManagedFeed(w http.ResponseWriter, r *http.Request) {
	if !a.allowed("feed:"+clientIP(r), 60, time.Minute) || r.Method != "GET" || r.URL.RawPath != "" ||
		r.URL.RawQuery != "" || r.URL.ForceQuery || !managedFeedPath.MatchString(r.URL.Path) {
		http.NotFound(w, r)
		return
	}
	token := strings.TrimPrefix(r.URL.Path, "/feed/")
	digest := managedDigest(token)
	var userID string
	err := a.db.QueryRowContext(r.Context(), `SELECT user_id FROM billing_managed_feeds
		WHERE raw_hash=? OR clash_hash=?`, digest, digest).Scan(&userID)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	g, err := a.currentManaged(a.db, userID, a.now().Unix())
	// The connection may have been waiting behind another store operation.
	now := a.now().Unix()
	if err != nil || now >= g.end || now < g.observed || now-g.observed > managedUsageWindow {
		http.NotFound(w, r)
		return
	}
	var payload []byte
	h := w.Header()
	switch {
	case subtle.ConstantTimeCompare([]byte(token), []byte(g.tokens.Raw)) == 1:
		payload = g.payload.Raw
		h.Set("Content-Type", "text/plain; charset=utf-8")
		h.Set("Content-Disposition", `attachment; filename="qingyu.txt"`)
	case subtle.ConstantTimeCompare([]byte(token), []byte(g.tokens.Clash)) == 1:
		payload = g.payload.Clash
		h.Set("Content-Type", "application/yaml")
		h.Set("Content-Disposition", `attachment; filename="qingyu.yaml"`)
	default:
		http.NotFound(w, r)
		return
	}
	h.Set("Subscription-Userinfo", fmt.Sprintf("upload=0; download=%d; total=%d; expire=%d", g.used, g.total, g.end))
	h.Set("Profile-Update-Interval", "1")
	h.Set("Content-Length", strconv.Itoa(len(payload)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(payload)
}
