package cloud

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"slices"
	"sync"
	"testing"
	"time"
)

// TestLocalTraffic is deliberately opt-in. The only target is an httptest
// listener on loopback using a temporary SQLite store. Twenty virtual users
// arrive together once per second, well below each user's rate limit.
func TestLocalTraffic(t *testing.T) {
	if os.Getenv("QY_LOAD") != "1" {
		t.Skip("set QY_LOAD=1 for the five-minute local check")
	}
	const clients = 20
	const bursts = 300
	a := newTestApp(t)
	site := httptest.NewServer(a.Handler())
	defer site.Close()
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: clients}}
	defer client.CloseIdleConnections()
	samples := make([]time.Duration, clients*bursts)
	for i := range samples {
		samples[i] = -1
	}
	var failures, peak int
	paths := []string{"/api/plans", "/api/info", "/api/session", "/api/plans"}
	start := time.Now()
	for round := 0; round < bursts; round++ {
		time.Sleep(time.Until(start.Add(time.Duration(round) * time.Second)))
		var wg sync.WaitGroup
		for i := range clients {
			wg.Go(func() {
				req, e := http.NewRequest("GET", site.URL+paths[(round+i)%len(paths)], nil)
				if e != nil {
					return
				}
				req.Host = "localhost"
				req.Header.Set("X-Real-IP", fmt.Sprintf("192.0.2.%d", i+1))
				then := time.Now()
				res, e := client.Do(req)
				if e != nil {
					t.Logf("transport failure %s %d %v", req.URL.Path, round, e)
					return
				}
				defer res.Body.Close()
				count, e := io.Copy(io.Discard, res.Body)
				if e == nil && count > 0 && res.StatusCode == http.StatusOK {
					samples[round*clients+i] = time.Since(then)
				} else {
					t.Logf("invalid response path=%s round=%d status=%d bytes=%d err=%v", req.URL.Path, round, res.StatusCode, count, e)
				}
			})
		}
		wg.Wait()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		peak = max(peak, int(m.Sys))
	}
	var simultaneous int
	for _, d := range samples {
		if d == 0 {
			simultaneous++
		}
		if d < 0 {
			failures++
		}
	}
	t.Logf("HTTP 200 with a non-empty body and zero measured elapsed time: %d", simultaneous)
	slices.Sort(samples)
	samples = samples[failures:]
	if len(samples) == 0 {
		t.Fatal("no responses")
	}
	p := func(q int) time.Duration { return samples[(len(samples)-1)*q/100].Round(time.Microsecond) }
	t.Logf("%d clients / %d seconds, success=%d errors=%d p50=%s p75=%s p95=%s p99=%s max=%s peak Go Sys=%d KiB", clients, bursts, len(samples), failures, p(50), p(75), p(95), p(99), p(100), peak/1024)
	if failures >= clients*bursts/1000 || p(95) > 100*time.Millisecond {
		t.Error("latency or error target missed")
	}
}
