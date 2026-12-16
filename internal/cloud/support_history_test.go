package cloud

import (
	"strings"
	"testing"
)

func TestTicketCursorAndAuditIntegrity(t *testing.T) {
	c := billingFixture(t)
	sam := c.signedIn(t, "register", "sam")
	eve := c.signedIn(t, "register", "eve")
	_, err := c.app.db.Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<108)
 INSERT INTO tickets(id,user_id,subject,status,created_at,updated_at) SELECT printf('%032x',i),(SELECT id FROM users WHERE email='sam@example.test'),'测试','closed',123,123 FROM n;
 INSERT INTO messages(ticket_id,body,author,created_at) SELECT id,'测试问题','user',123 FROM tickets;`)
	if err != nil {
		t.Fatal(err)
	}
	var page struct {
		Tickets    []ticket
		NextCursor string
	}
	sam.call(t, "/tickets", "", 200, &page)
	if len(page.Tickets) != 100 || page.NextCursor == "" {
		t.Fatal("expected continuation")
	}
	prev := page.Tickets[99].ID
	path := "/tickets?before=" + page.NextCursor
	eve.call(t, path, "", 400, nil)
	sam.call(t, path, "", 200, &page)
	if len(page.Tickets) != 8 || page.NextCursor != "" || page.Tickets[0].ID == prev {
		t.Fatal("invalid second page")
	}
	if _, err = c.app.db.Exec(`CREATE TRIGGER ignore_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(IGNORE); END`); err != nil {
		t.Fatal(err)
	}
	sam.call(t, "/tickets", `{"subject":"测试工单","body":"不应写入"}`, 500, nil)
	if strings.Contains(sam.request("/tickets", "").Body.String(), "不应写入") {
		t.Fatal("unaudited mutation")
	}
}

func TestAuditIgnoreFailsClosed(t *testing.T) {
	a := newTestApp(t)
	if _, err := a.db.Exec(`CREATE TRIGGER ignore_audit BEFORE INSERT ON audit_log BEGIN SELECT RAISE(IGNORE); END`); err != nil {
		t.Fatal(err)
	}
	tx, e := a.db.Begin()
	if e != nil {
		t.Fatal(e)
	}
	defer tx.Rollback()
	if audit(tx, 100, "actor", "info.update", "public") == nil {
		t.Fatal("audit row not inserted")
	}
}

func TestDescriptionDoesNotRefreshExpiredEvidence(t *testing.T) {
	old := []statusRecord{{ID: "app", Name: "app", Status: "routed", Detail: "核验过", CheckedAt: 100}}
	next := []statusRecord{{ID: "app", Name: "app", Status: "routed", Detail: "更正错字", CheckedAt: 100}}
	if !validateStatuses(next, old, false, 900000) || next[0].CheckedAt != 100 {
		t.Fatal("editing copy changed old evidence time")
	}
	next[0].CheckedAt = -1
	if !validateStatuses(next, old, false, 900000) || next[0].CheckedAt != 900000 {
		t.Fatal("explicit recheck time not applied")
	}
}
