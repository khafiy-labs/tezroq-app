package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Event is one outbox event as sent on the dashboard stream.
type Event struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	OrderID   *string   `json:"order_id,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// lag covers transactions that commit after later ones: their created_at is
// the transaction start, so the stream looks back this far on every poll.
const lag = 10 * time.Second

// stream remembers what was sent so that the look-back sends nothing twice.
type stream struct {
	user  string
	since time.Time
	sent  map[string]time.Time
}

// poll checks the session, membership and permission again, then returns the
// events of the active store committed since the last poll. Every check runs
// on every poll, so a revoked session or permission ends the stream.
func (h Handler) poll(ctx context.Context, cookie, storeID string, st *stream) ([]Event, error) {
	var out []Event
	err := pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
		s, err := login.ActiveSeller(ctx, tx, cookie)
		if errors.Is(err, pgx.ErrNoRows) {
			return errUnauthorized
		}
		if err != nil {
			return err
		}
		user, err := login.FindUser(ctx, tx, s)
		if err != nil {
			return err
		}
		if storeID != s.StoreID {
			return errForbidden
		}
		m, err := active(ctx, tx, user, &s, access.StoreRead)
		if err != nil {
			return err
		}
		st.user = user
		if st.sent == nil {
			st.sent = map[string]time.Time{}
			return tx.QueryRow(ctx, "SELECT now()").Scan(&st.since)
		}
		// The WHERE clause repeats what RLS enforces.
		rows, err := tx.Query(ctx, `SELECT id::text,kind,order_id::text,created_at FROM tezroq.outbox
 WHERE organization_id=$1 AND store_id=$2 AND created_at>$3
 AND CASE split_part(kind,'.',1) WHEN 'order' THEN $4::bool WHEN 'payment' THEN $5::bool WHEN 'refund' THEN $5::bool
  WHEN 'stock' THEN $6::bool WHEN 'inventory' THEN $6::bool WHEN 'chat' THEN $7::bool ELSE true END
 ORDER BY created_at,id LIMIT 500`, s.OrganizationID, s.StoreID, st.since.Add(-lag),
			m.Permissions[access.OrderRead] == access.ScopeStore,
			m.Permissions[access.FinanceRead] == access.ScopeStore,
			m.Permissions[access.InventoryRead] == access.ScopeStore,
			m.Permissions[access.ChatRead] == access.ScopeStore)
		if err != nil {
			return err
		}
		events, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Event])
		if err != nil {
			return err
		}
		for _, e := range events {
			if _, ok := st.sent[e.ID]; ok {
				continue
			}
			st.sent[e.ID] = e.CreatedAt
			out = append(out, e)
			if e.CreatedAt.After(st.since) {
				st.since = e.CreatedAt
			}
		}
		for id, at := range st.sent {
			if at.Before(st.since.Add(-2 * lag)) {
				delete(st.sent, id)
			}
		}
		return nil
	})
	return out, err
}

// events streams the active store's events to the dashboard as server-sent
// events. The stream closes as soon as the session, the membership or the
// store.read permission is gone.
func (h Handler) events(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie("__Host-session")
	if err != nil || cookie.Value == "" {
		fail(w, errUnauthorized)
		return
	}
	ctx, storeID := r.Context(), chi.URLParam(r, "store_id")
	var st stream
	if _, err := h.poll(ctx, cookie.Value, storeID, &st); err != nil {
		fail(w, err)
		return
	}
	if !streams.acquire(st.user) {
		fail(w, &api.Error{Status: 429, Code: "STREAM_LIMIT"})
		return
	}
	defer streams.release(st.user)
	rc := http.NewResponseController(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	// The server ReadTimeout would otherwise cancel the stream after 35s.
	_ = rc.SetReadDeadline(time.Time{})
	_ = rc.SetWriteDeadline(time.Time{})
	every := h.EventInterval
	if every <= 0 {
		every = time.Second
	}
	tick := time.NewTicker(every)
	defer tick.Stop()
	quiet := time.Now()
	if _, err := fmt.Fprint(w, ": ready\n\n"); err != nil || rc.Flush() != nil {
		return
	}
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		events, err := h.poll(ctx, cookie.Value, storeID, &st)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			reason := "STORE_FAILED"
			var e *api.Error
			if errors.As(err, &e) {
				reason = e.Code
			}
			fmt.Fprintf(w, "event: closed\ndata: {\"code\":%q}\n\n", reason)
			_ = rc.Flush()
			return
		}
		for _, e := range events {
			data, _ := json.Marshal(e)
			fmt.Fprintf(w, "id: %s\nevent: %s\ndata: %s\n\n", e.ID, e.Kind, data)
		}
		if len(events) == 0 && time.Since(quiet) < 15*time.Second {
			continue
		}
		if len(events) == 0 {
			fmt.Fprint(w, ": ping\n\n")
		}
		quiet = time.Now()
		if rc.Flush() != nil {
			return
		}
	}
}
