package cloud

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

func TestBillingMeterLinuxOwnershipAndMode(t *testing.T) {
	base := t.TempDir()
	dir := filepath.Join(base, "meter")
	if err := os.Mkdir(dir, 0750); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "readings.json")
	if err := os.WriteFile(file, []byte(meterBatch()), 0640); err != nil {
		t.Fatal(err)
	}
	check := func(path string, want bool) {
		t.Helper()
		f, err := openMeterFile(path)
		if f != nil {
			f.Close()
		}
		if (err == nil) != want {
			t.Fatalf("unexpected trust result for %s", filepath.Base(path))
		}
	}
	if os.Geteuid() != 0 {
		check(file, false)
		return
	}
	check(file, true)
	for _, target := range []string{file, dir} {
		info, err := os.Stat(target)
		if err != nil {
			t.Fatal(err)
		}
		for _, mode := range []os.FileMode{0020, 0002} {
			if err := os.Chmod(target, info.Mode().Perm()|mode); err != nil {
				t.Fatal(err)
			}
			check(file, false)
		}
		if err := os.Chmod(target, info.Mode().Perm()); err != nil {
			t.Fatal(err)
		}
		if err := os.Chown(target, 65534, -1); err != nil {
			t.Fatal(err)
		}
		check(file, false)
		if err := os.Chown(target, 0, -1); err != nil {
			t.Fatal(err)
		}
		check(file, true)
	}
	alias := filepath.Join(base, "alias")
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	check(filepath.Join(alias, "readings.json"), false)
	fifo := filepath.Join(dir, "stream")
	if err := syscall.Mkfifo(fifo, 0600); err != nil {
		t.Fatal(err)
	}
	check(fifo, false)
}
