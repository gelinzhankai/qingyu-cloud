package cloud

import "net/http"

func (a *App) supportRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/admin/audit", a.admin(a.events))
	mux.HandleFunc("GET /api/info", func(w http.ResponseWriter, r *http.Request) { a.getInfo(w, true) })
	mux.HandleFunc("GET /api/admin/info", a.admin(func(w http.ResponseWriter, r *http.Request, u Actor) { a.getInfo(w, false) }))
	mux.HandleFunc("POST /api/admin/info", a.admin(a.saveInfo))
	mux.HandleFunc("POST /api/tickets", a.member(a.ticketAction(false, "create")))
	for _, admin := range []bool{false, true} {
		guard, base := a.member, "/api/tickets"
		if admin {
			guard, base = a.admin, "/api/admin/tickets"
		}
		mux.HandleFunc("GET "+base, guard(a.tickets(admin)))
		mux.HandleFunc("POST "+base+"/{id}/reply", guard(a.ticketAction(admin, "reply")))
		mux.HandleFunc("POST "+base+"/{id}/close", guard(a.ticketAction(admin, "close")))
	}
}

func (a *App) events(w http.ResponseWriter, r *http.Request, u Actor) {
	rows, e := a.db.QueryContext(r.Context(), "SELECT at,actor,action,target FROM audit_log ORDER BY id DESC LIMIT 200")
	if e != nil {
		internalError(w)
		return
	}
	defer rows.Close()
	results := make([]map[string]any, 0)
	for rows.Next() {
		var at int64
		var actor, action, target string
		if e = rows.Scan(&at, &actor, &action, &target); e != nil {
			internalError(w)
			return
		}
		results = append(results, map[string]any{"at": at, "actor": actor, "action": action, "target": target})
	}
	if rows.Err() != nil {
		internalError(w)
		return
	}
	send(w, 200, map[string]any{"events": results})
}
