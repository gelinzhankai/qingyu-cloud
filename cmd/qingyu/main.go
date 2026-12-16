// Command qingyu serves the shop over loopback. Privileged commands take
// sensitive inputs only from stdin, never process arguments or request URLs.
package main

import (
	"context"
	"crypto/rand"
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

func command(args []string, in io.Reader, out io.Writer) error {
	// OpenExisting applies schema upgrades. Validate the complete invocation
	// before even loading the store key, including for reads and backups.
	run, err := prepareCommand(args, in, out)
	if err != nil {
		return err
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
		conf.AdminLogin = os.Getenv("QY_ADMIN_LOGIN")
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
	if err := run(a); err != nil {
		return err
	}
	switch cmd {
	case "serve", "preview", "period":
		return nil // These commands provide their own output.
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
