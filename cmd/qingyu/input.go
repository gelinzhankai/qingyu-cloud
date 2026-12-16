package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gelinzhankai/qingyu-cloud/internal/cloud"
)

// The JSON decoder matches field names case-insensitively. Never let nulls
// or duplicate keys turn a measured stop into an unconditional stop.
func readInput(in io.Reader, dst any) bool {
	raw, err := io.ReadAll(io.LimitReader(in, 65537))
	if err != nil || len(raw) > 65536 || !utf8.Valid(raw) {
		return false
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if token, err := d.Token(); err != nil || token != json.Delim('{') {
		return false
	}
	seen := make(map[string]bool)
	for d.More() {
		token, err := d.Token()
		key, ok := token.(string)
		key = strings.ToLower(key)
		var value json.RawMessage
		if err != nil || !ok || seen[key] || d.Decode(&value) != nil || bytes.Equal(value, []byte("null")) {
			return false
		}
		seen[key] = true
	}
	d = json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	return d.Decode(dst) == nil && d.Decode(new(any)) == io.EOF
}

func decodeContent(s string) ([]byte, bool) {
	value, err := base64.StdEncoding.Strict().DecodeString(s)
	return value, err == nil && base64.StdEncoding.EncodeToString(value) == s && cloud.ValidManagedBody(value)
}

func backupTarget(path string) bool {
	if strings.TrimSpace(path) == "" {
		return false
	}
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		return false
	}
	dir, err := os.Stat(filepath.Dir(path))
	return err == nil && dir.IsDir()
}

type operation func(*cloud.App) error

func prepareCommand(args []string, in io.Reader, out io.Writer) (operation, error) {
	usage := errors.New("expected init, serve, check, backup FILE, admin, preview, deliver, deliver-managed, disable-managed, period, usage or observations")
	if len(args) == 0 || len(args) != 1 && !(len(args) == 2 && args[0] == "backup") {
		return nil, usage
	}
	switch args[0] {
	case "init", "check":
		return (*cloud.App).Check, nil
	case "serve":
		addr := env("QY_ADDR", "127.0.0.1:7480")
		if !localAddress(addr) {
			return nil, usage
		}
		return func(a *cloud.App) error { return serve(a, addr, out) }, nil
	case "backup":
		if len(args) != 2 || !backupTarget(args[1]) {
			return nil, usage
		}
		return func(a *cloud.App) error { return a.Snapshot(args[1]) }, nil
	case "admin":
		var p struct{ Email, Password, TotpSecret string }
		if !readInput(in, &p) || !cloud.ValidAdminInput(p.Email, p.Password, p.TotpSecret) {
			return nil, usage
		}
		return func(a *cloud.App) error { return a.BootstrapAdmin(p.Email, p.Password, p.TotpSecret) }, nil
	case "preview":
		var p struct{ OrderID string }
		if !readInput(in, &p) || strings.TrimSpace(p.OrderID) == "" {
			return nil, usage
		}
		return func(a *cloud.App) error {
			result, err := a.DeliveryPreview(p.OrderID)
			if err != nil {
				return err
			}
			return json.NewEncoder(out).Encode(result)
		}, nil
	case "deliver":
		var p struct {
			OrderID, ProfileID, URL, ClashURL string
			GB                                int
			ExpiresAt                         int64
		}
		if !readInput(in, &p) || strings.TrimSpace(p.OrderID) == "" || !cloud.ValidProfileID(p.ProfileID) ||
			p.GB <= 0 || p.ExpiresAt <= 0 || !cloud.ValidDeliveryLinks(os.Getenv("QY_DELIVERY_HOST"), p.URL, p.ClashURL) {
			return nil, usage
		}
		return func(a *cloud.App) error {
			return a.Deliver(p.OrderID, p.ProfileID, p.URL, p.ClashURL, p.GB, p.ExpiresAt)
		}, nil
	case "deliver-managed":
		var p struct {
			OrderID, ProfileID, RawBase64, ClashBase64 string
			GB                                         int
			ExpiresAt                                  int64
		}
		if !readInput(in, &p) || strings.TrimSpace(p.OrderID) == "" || !cloud.ValidProfileID(p.ProfileID) ||
			p.GB <= 0 || p.ExpiresAt <= 0 {
			return nil, usage
		}
		raw, rawOK := decodeContent(p.RawBase64)
		clash, clashOK := decodeContent(p.ClashBase64)
		if !rawOK || !clashOK {
			return nil, usage
		}
		return func(a *cloud.App) error {
			return a.DeliverManaged(p.OrderID, p.ProfileID, p.GB, p.ExpiresAt, raw, clash)
		}, nil
	case "disable-managed", "usage":
		var p struct {
			ProfileID                      string
			StartAt, ObservedAt, UsedBytes *int64
		}
		if !readInput(in, &p) || !cloud.ValidProfileID(p.ProfileID) {
			return nil, usage
		}
		stop := args[0] == "disable-managed"
		if stop && p.StartAt == nil && p.ObservedAt == nil && p.UsedBytes == nil {
			return func(a *cloud.App) error { return a.DisableManaged(p.ProfileID) }, nil
		}
		now := time.Now().Unix()
		if p.StartAt == nil || p.ObservedAt == nil || p.UsedBytes == nil || *p.StartAt <= 0 ||
			*p.ObservedAt < *p.StartAt || *p.ObservedAt > now || *p.UsedBytes < 0 ||
			(stop && !cloud.FreshMeterReading(*p.ObservedAt, now)) {
			return nil, usage
		}
		record := (*cloud.App).SyncUsage
		if stop {
			record = (*cloud.App).DisableManagedWithUsage
		}
		return func(a *cloud.App) error { return record(a, p.ProfileID, *p.StartAt, *p.UsedBytes, *p.ObservedAt) }, nil
	case "period":
		var p struct{ ProfileID string }
		if !readInput(in, &p) || !cloud.ValidProfileID(p.ProfileID) {
			return nil, usage
		}
		return func(a *cloud.App) error {
			start, end, err := a.CurrentPeriod(p.ProfileID)
			if err != nil {
				return err
			}
			return json.NewEncoder(out).Encode(map[string]int64{"startAt": start, "endAt": end})
		}, nil
	case "observations":
		var p struct{ Checks []cloud.Observation }
		if !readInput(in, &p) || len(p.Checks) == 0 || len(p.Checks) > 64 {
			return nil, usage
		}
		now := time.Now().Unix()
		for _, v := range p.Checks {
			if strings.TrimSpace(v.ID) == "" || strings.TrimSpace(v.Status) == "" || !v.Timely(now) ||
				(v.Status != "unknown" && strings.TrimSpace(v.Detail) == "") {
				return nil, usage
			}
		}
		return func(a *cloud.App) error { return a.RecordChecks(p.Checks) }, nil
	default:
		return nil, usage
	}
}
