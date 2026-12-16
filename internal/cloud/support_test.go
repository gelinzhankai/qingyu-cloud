package cloud

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"
)

func supportDo(t *testing.T, a *App, who *http.Cookie, path string, body any, expected int, out any) {
	t.Helper()
	r := authRequest(a, path, body, who, "192.0.2.16")
	if r.Code != expected {
		t.Fatalf("%s: %d want %d", path, r.Code, expected)
	}
	if out != nil {
		if err := json.Unmarshal(r.Body.Bytes(), out); err != nil {
			t.Fatal(err)
		}
	}
}

func TestInfoEditFreshness(t *testing.T) {
	c := billingFixture(t)
	admin := c.signedIn(t, "admin", "ops")
	c.call(t, "/admin/info", "", 401, nil)
	var info struct {
		Notice  string           `json:"notice"`
		Version int              `json:"version"`
		Lines   []map[string]any `json:"lines"`
		Apps    []map[string]any `json:"apps"`
	}
	admin.call(t, "/admin/info", "", 200, &info)
	if len(info.Lines) != 2 || len(info.Apps) != 17 {
		t.Fatal("missing default catalog")
	}
	info.Lines[0]["status"] = "ok"
	info.Apps[0]["status"] = "routed"
	post := func(status int) {
		payload, _ := json.Marshal(info)
		admin.call(t, "/admin/info", string(payload), status, nil)
	}
	post(400)
	info.Lines[0]["detail"] = "直连检查通过"
	info.Apps[0]["detail"] = "网页接口检查通过"
	info.Apps[0]["checkedAt"] = 10000000000
	post(200)
	post(409)
	c.call(t, "/info", "", 200, &info)
	now := c.app.now()
	if info.Lines[0]["status"] != "ok" || info.Apps[0]["status"] != "routed" || int64(info.Apps[0]["checkedAt"].(float64)) != now.Unix() {
		t.Fatal("status or evidence time invalid")
	}
	c.app.now = func() time.Time { return now.Add(25 * time.Hour) }
	c.call(t, "/info", "", 200, &info)
	if info.Lines[0]["status"] != "unknown" || info.Apps[0]["status"] != "routed" || info.Lines[0]["detail"] != "" {
		t.Fatal("line evidence stale")
	}
	c.app.now = func() time.Time { return now.Add(8 * 24 * time.Hour) }
	c.call(t, "/info", "", 200, &info)
	if info.Apps[0]["status"] != "unknown" || info.Apps[0]["detail"] != "" {
		t.Fatal("stale evidence rendered")
	}
}

func TestSupportIsolationAndClosure(t *testing.T) {
	c := billingFixture(t)
	admin := c.signedIn(t, "admin", "support")
	sam := c.signedIn(t, "register", "sam").cookies[0]
	eve := c.signedIn(t, "register", "eve").cookies[0]
	var result struct {
		Ticket struct {
			ID, Status string
			Messages   []struct{ By, Body string }
		}
	}
	create := map[string]string{"subject": "导入遇到问题", "body": "如何检查连接？"}
	supportDo(t, c.app, sam, "tickets", create, 200, &result)
	if len(result.Ticket.Messages) != 1 || result.Ticket.Status != "open" {
		t.Fatal("missing first message")
	}
	route := "tickets/" + result.Ticket.ID
	msg := map[string]string{"body": "请描述错误提示"}
	supportDo(t, c.app, eve, route+"/reply", msg, 404, nil)
	supportDo(t, c.app, eve, "admin/"+route+"/reply", msg, 403, nil)
	supportDo(t, c.app, eve, route+"/close", struct{}{}, 404, nil)
	req := authRequest(c.app, "tickets", nil, eve, "192.0.2.16")
	if req.Code != 200 || strings.Contains(req.Body.String(), result.Ticket.ID) || !strings.Contains(req.Body.String(), "[]") {
		t.Fatal("other user's ticket visible")
	}
	supportDo(t, c.app, admin.cookies[0], "admin/"+route+"/reply", msg, 200, &result)
	if result.Ticket.Status != "answered" || len(result.Ticket.Messages) != 2 || result.Ticket.Messages[1].By != "admin" {
		t.Fatal("reply missing")
	}
	supportDo(t, c.app, sam, route+"/close", map[string]any{}, 200, &result)
	if result.Ticket.Status != "closed" {
		t.Fatal("closure failed")
	}
	supportDo(t, c.app, sam, route+"/reply", msg, 409, nil)
	supportDo(t, c.app, admin.cookies[0], "admin/"+route+"/reply", msg, 409, nil)
	supportDo(t, c.app, sam, "tickets", map[string]string{"subject": "单", "body": "太短"}, 400, nil)
	events := admin.request("/admin/audit", "")
	if events.Code != 200 || !strings.Contains(events.Body.String(), "ticket.reply") || strings.Contains(events.Body.String(), msg["body"]) {
		t.Fatal("invalid audit")
	}
}
