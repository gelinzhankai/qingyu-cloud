// Command qingyu serves the shop over loopback. Privileged commands take
// sensitive inputs only from stdin, never process arguments or request URLs.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"syscall"
	"time"

	"github.com/gelinzhankai/qingyu-cloud/internal/cloud"
)

func main() {
	if err := command(os.Args[1:], os.Stdin, os.Stdout); err != nil {
		// Driver, JSON and filesystem errors can carry confidential input.
		fmt.Fprintln(os.Stderr, "操作未完成。请检查服务状态、命令参数、密钥与数据目录。")
		os.Exit(1)
	}
}

func env(name, fallback string) string {
	if s := os.Getenv(name); s != "" {
		return s
	}
	return fallback
}

func localAddress(addr string) bool {
	host, port, e := net.SplitHostPort(addr)
	n, err := strconv.Atoi(port)
	return e == nil && err == nil && n > 0 && n < 65536 && net.ParseIP(host).IsLoopback()
}

func initialize(dir, path, keyFile string) error {
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		return errors.New("store already exists")
	}
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.OpenFile(keyFile, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	var key [32]byte
	rand.Read(key[:])
	if _, err = f.Write(key[:]); err != nil {
		return err
	}
	return f.Sync()
}

// An explicit null or duplicate must never turn a measured stop into an
// unconditional stop. Pointers alone cannot distinguish null from omission.
type stopField[T any] struct {
	value   T
	present bool
}

func (f *stopField[T]) UnmarshalJSON(raw []byte) error {
	if f.present || bytes.Equal(raw, []byte("null")) {
		return errors.New("invalid stop field")
	}
	f.present = true
	return json.Unmarshal(raw, &f.value)
}

func command(args []string, in io.Reader, out io.Writer) error {
	usage := errors.New("expected init, serve, check, backup FILE, admin, preview, deliver, deliver-managed, disable-managed, period, usage or observations")
	if len(args) == 0 || len(args) != 1 && !(len(args) == 2 && args[0] == "backup") {
		return usage
	}
	cmd := args[0]
	dir := env("QY_DATA", "run")
	keyFile := env("QY_KEY_FILE", filepath.Join(dir, "store.key"))
	path := filepath.Join(dir, "store.db")
	if cmd == "init" {
		if err := initialize(dir, path, keyFile); err != nil {
			return err
		}
	} else if info, e := os.Stat(path); e != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("no store")
	}
	b, err := os.ReadFile(keyFile)
	if err != nil || len(b) != 32 {
		return errors.New("invalid key")
	}
	conf := cloud.Config{
		Database: path, Key: [32]byte(b), Origin: env("QY_ORIGIN", "http://127.0.0.1:7480"),
		DeliveryHost: os.Getenv("QY_DELIVERY_HOST"),
	}
	if cmd == "serve" {
		conf.StaticDir = env("QY_STATIC", filepath.Join("dist", "public"))
	}
	open := cloud.OpenExisting
	if cmd == "init" {
		open = cloud.Create
	}
	a, err := open(conf)
	if err != nil {
		return err
	}
	defer a.Close()
	read := func(dst any) error {
		raw, e := io.ReadAll(io.LimitReader(in, 65537))
		if e != nil {
			return e
		}
		if len(raw) > 65536 {
			return usage
		}
		raw = bytes.TrimSpace(raw)
		if len(raw) == 0 || raw[0] != '{' {
			return usage
		}
		d := json.NewDecoder(bytes.NewReader(raw))
		d.DisallowUnknownFields()
		if d.Decode(dst) != nil || d.Decode(new(any)) != io.EOF {
			return usage
		}
		return nil
	}
	switch cmd {
	case "serve":
		return serve(a, env("QY_ADDR", "127.0.0.1:7480"), out)
	case "init", "check":
		err = a.Check()
	case "backup":
		if len(args) != 2 {
			return usage
		}
		err = a.Snapshot(args[1])
	case "admin":
		var p struct{ Email, Password, TotpSecret string }
		if read(&p) != nil {
			return usage
		}
		err = a.BootstrapAdmin(p.Email, p.Password, p.TotpSecret)
	case "preview":
		var p struct{ OrderID string }
		if read(&p) != nil || p.OrderID == "" {
			return usage
		}
		result, e := a.DeliveryPreview(p.OrderID)
		if e != nil {
			return e
		}
		return json.NewEncoder(out).Encode(result)
	case "deliver":
		var p struct {
			OrderID, ProfileID, URL, ClashURL string
			GB                                int
			ExpiresAt                         int64
		}
		if read(&p) != nil {
			return usage
		}
		err = a.Deliver(p.OrderID, p.ProfileID, p.URL, p.ClashURL, p.GB, p.ExpiresAt)
	case "deliver-managed":
		var p struct {
			OrderID, ProfileID, RawBase64, ClashBase64 string
			GB                                         int
			ExpiresAt                                  int64
		}
		if read(&p) != nil {
			return usage
		}
		decode := func(s string) ([]byte, bool) {
			value, err := base64.StdEncoding.Strict().DecodeString(s)
			return value, err == nil && base64.StdEncoding.EncodeToString(value) == s
		}
		raw, ok := decode(p.RawBase64)
		if !ok {
			return usage
		}
		clash, ok := decode(p.ClashBase64)
		if !ok {
			return usage
		}
		err = a.DeliverManaged(p.OrderID, p.ProfileID, p.GB, p.ExpiresAt, raw, clash)
	case "disable-managed":
		var p struct {
			ProfileID                      stopField[string]
			StartAt, ObservedAt, UsedBytes stopField[int64]
		}
		if read(&p) != nil || !p.ProfileID.present {
			return usage
		}
		switch {
		case !p.StartAt.present && !p.ObservedAt.present && !p.UsedBytes.present:
			err = a.DisableManaged(p.ProfileID.value)
		case p.StartAt.present && p.ObservedAt.present && p.UsedBytes.present:
			err = a.DisableManagedWithUsage(p.ProfileID.value, p.StartAt.value, p.UsedBytes.value, p.ObservedAt.value)
		default:
			return usage
		}
	case "period":
		var p struct{ ProfileID string }
		if read(&p) != nil {
			return usage
		}
		start, end, e := a.CurrentPeriod(p.ProfileID)
		if e != nil {
			return e
		}
		return json.NewEncoder(out).Encode(map[string]int64{"startAt": start, "endAt": end})
	case "usage":
		var p struct {
			ProfileID           string
			StartAt, ObservedAt int64
			UsedBytes           *int64
		}
		if read(&p) != nil || p.UsedBytes == nil {
			return usage
		}
		err = a.SyncUsage(p.ProfileID, p.StartAt, *p.UsedBytes, p.ObservedAt)
	case "observations":
		var p struct{ Checks []cloud.Observation }
		if read(&p) != nil || len(p.Checks) == 0 || len(p.Checks) > 64 {
			return usage
		}
		err = a.RecordChecks(p.Checks)
	default:
		return usage
	}
	if err != nil {
		return err
	}
	return json.NewEncoder(out).Encode(map[string]bool{"ok": true})
}

// One worker reads the configured path at startup and then on each tick.
// Calls never overlap, and the caller joins it before closing the database.
func startMeter(ctx context.Context, a *cloud.App, interval time.Duration) <-chan struct{} {
	done := make(chan struct{})
	file := os.Getenv("QY_METER_FILE")
	if file == "" {
		close(done)
		return done
	}
	go func() {
		defer close(done)
		tick := time.NewTicker(interval)
		defer tick.Stop()
		failed := false
		for ctx.Err() == nil {
			err := a.ImportMeterFile(ctx, file)
			if err != nil && !failed && ctx.Err() == nil {
				log.Print("计量文件暂不可用，将在下一次更新时重试。")
			}
			failed = err != nil
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
		}
	}()
	return done
}

func serve(a *cloud.App, addr string, out io.Writer) error {
	if !localAddress(addr) {
		return errors.New("loopback address required")
	}
	if err := a.Check(); err != nil {
		return err
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	defer listener.Close()
	server := &http.Server{Handler: a.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 12 * time.Second,
		IdleTimeout: 45 * time.Second, WriteTimeout: 2 * time.Minute, MaxHeaderBytes: 16384,
		ErrorLog: log.New(io.Discard, "", 0)}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	done := make(chan error, 1)
	go func() { done <- server.Serve(listener) }()
	meterDone := startMeter(ctx, a, 15*time.Second)
	defer func() { stop(); <-meterDone }()
	fmt.Fprintln(out, "轻羽云已就绪")
	select {
	case e := <-done:
		return e
	case <-ctx.Done():
		drain, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		return server.Shutdown(drain)
	}
}
