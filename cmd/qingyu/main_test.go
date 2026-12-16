package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalBootstrapAndBackup(t *testing.T) {
	root := t.TempDir()
	t.Setenv("QY_DATA", root)
	t.Setenv("QY_KEY_FILE", filepath.Join(root, "store.key"))
	t.Setenv("QY_ORIGIN", "http://localhost:7490")
	var stdout bytes.Buffer
	run := func(args []string, in string) error { return command(args, strings.NewReader(in), &stdout) }
	if run([]string{"check"}, "") == nil {
		t.Fatal("check initialized an empty database")
	}
	if err := run([]string{"init"}, ""); err != nil {
		t.Fatal(err)
	}
	if run([]string{"init"}, "") == nil {
		t.Fatal("reinitialization must not overwrite key")
	}
	if err := run([]string{"check"}, ""); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"backup", filepath.Join(root, "copy.db")}, ""); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"admin"}, `{"email":"operator@example.test","password":"do-not-log-this","totpSecret":"GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"}`); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(stdout.String(), "do-not-log") || strings.Contains(stdout.String(), "GEZD") {
		t.Fatal("exposed CLI input")
	}
	if run([]string{"deliver"}, `{"unexpected":1}`) == nil {
		t.Fatal("unknown field accepted")
	}
	if run([]string{"deliver"}, `{}{}`) == nil {
		t.Fatal("multiple JSON objects accepted")
	}
	if err := os.Remove(filepath.Join(root, "store.key")); err != nil {
		t.Fatal(err)
	}
	if run([]string{"init"}, "") == nil {
		t.Fatal("initialized over existing database with lost key")
	}
}

func TestLocalListenerOnly(t *testing.T) {
	for _, addr := range []string{":8271", "0.0.0.0:8271", "public.example:80", "localhost:1234", "[::]:1234"} {
		if localAddress(addr) {
			t.Fatal("external bind accepted")
		}
	}
	if !localAddress("127.0.0.1:18100") {
		t.Fatal("loopback rejected")
	}
}
