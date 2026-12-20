package database

import (
	"bufio"
	"crypto/sha256"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// frame is one server-sent event: its type and data line.
type frame struct{ event, data string }

// openStream connects to the dashboard stream and sends its frames on the
// returned channel, which closes when the server ends the stream.
func openStream(t *testing.T, url, cookie string) (<-chan frame, int) {
	t.Helper()
	req, _ := http.NewRequestWithContext(t.Context(), "GET", url, nil)
	req.AddCookie(&http.Cookie{Name: "__Host-session", Value: cookie})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 200 {
		res.Body.Close()
		return nil, res.StatusCode
	}
	if res.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("stream content type %q", res.Header.Get("Content-Type"))
	}
	out := make(chan frame, 64)
	go func() {
		defer close(out)
		defer res.Body.Close()
		scan := bufio.NewScanner(res.Body)
		var f frame
		for scan.Scan() {
			line := scan.Text()
			switch {
			case strings.HasPrefix(line, "event: "):
				f.event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				f.data = strings.TrimPrefix(line, "data: ")
			case line == "" && f.event != "":
				out <- f
				f = frame{}
			}
		}
	}()
	return out, 200
}

// next waits for the next frame; ok is false when the stream closed.
func next(t *testing.T, frames <-chan frame) (frame, bool) {
	t.Helper()
	select {
	case f, ok := <-frames:
		return f, ok
	case <-time.After(5 * time.Second):
		t.Fatal("stream timed out")
		return frame{}, false
	}
}

func checkStream(t *testing.T, p *pgxpool.Pool, url string) {
	const (
		orgS     = "10000000-0000-4000-8000-0000000000a1"
		orgT     = "10000000-0000-4000-8000-0000000000a2"
		storeS   = "20000000-0000-4000-8000-0000000000a1"
		storeT   = "20000000-0000-4000-8000-0000000000a2"
		userS    = "30000000-0000-4000-8000-0000000000a1"
		userT    = "30000000-0000-4000-8000-0000000000a2"
		userO    = "30000000-0000-4000-8000-0000000000a3"
		cookieS  = "stream-seller-s"
		cookieT  = "stream-seller-t"
		ownKind  = "stream.own.v1"
		ownKindT = "stream.other.v1"
	)
	ctx := t.Context()
	admin, err := pgx.Connect(ctx, url)
	if err != nil {
		t.Fatal("cannot inspect disposable database")
	}
	defer admin.Close(ctx)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := admin.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO tezroq.users(id,email) VALUES ($1,'stream-s@example.org'),($2,'stream-t@example.org'),($3,'stream-o@example.org')`, userS, userT, userO)
	exec(`INSERT INTO tezroq.organizations(id,name) VALUES ($1,'Stream S'),($2,'Stream T')`, orgS, orgT)
	exec(`INSERT INTO tezroq.stores(organization_id,id,name,slug) VALUES ($1,$2,'S','stream-s'),($3,$4,'T','stream-t')`, orgS, storeS, orgT, storeT)
	exec(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role) VALUES ($1,$2,$3,'owner'),($4,$5,$6,'owner'),($1,$2,$7,'owner')`, orgS, storeS, userS, orgT, storeT, userT, userO)
	for _, s := range [][4]string{{cookieS, "stream-s@example.org", orgS, storeS}, {cookieT, "stream-t@example.org", orgT, storeT}} {
		h := sha256.Sum256([]byte(s[0]))
		exec(`INSERT INTO tezroq.sessions(digest,provider,external_id,organization_id,store_id) VALUES ($1,'email',$2,$3,$4)`, h[:], s[1], s[2], s[3])
	}
	defer exec(`DELETE FROM tezroq.outbox WHERE store_id IN ($1,$2)`, storeS, storeT)

	router := chi.NewRouter()
	store.Handler{DB: p, EventInterval: 50 * time.Millisecond}.Register(router)
	server := httptest.NewServer(router)
	defer server.Close()
	defer server.CloseClientConnections()
	path := func(id string) string { return server.URL + "/api/v1/stores/" + id + "/events" }

	if _, code := openStream(t, path(storeT), cookieS); code != 403 {
		t.Fatalf("T01 foreign store stream got %d want 403", code)
	}
	if _, code := openStream(t, path(storeS), ""); code != 401 {
		t.Fatalf("stream without session got %d want 401", code)
	}
	streamS, _ := openStream(t, path(storeS), cookieS)
	streamT, _ := openStream(t, path(storeT), cookieT)
	// Both streams are open at the same time while both stores produce events.
	for i := 0; i < 3; i++ {
		exec(`INSERT INTO tezroq.outbox(organization_id,store_id,kind) VALUES ($1,$2,$3),($4,$5,$6)`, orgS, storeS, ownKind, orgT, storeT, ownKindT)
	}
	for _, c := range []struct {
		frames <-chan frame
		want   string
	}{{streamS, ownKind}, {streamT, ownKindT}} {
		for i := 0; i < 3; i++ {
			f, ok := next(t, c.frames)
			if !ok || f.event != c.want {
				t.Fatalf("T01 stream got %+v want %s", f, c.want)
			}
		}
	}
	// Revoking access closes an open stream.
	exec(`UPDATE tezroq.memberships SET blocked_at=now() WHERE user_id=$1`, userS)
	exec(`UPDATE tezroq.sessions SET expires_at=now() WHERE external_id='stream-t@example.org'`)
	for _, c := range []struct {
		frames <-chan frame
		code   string
	}{{streamS, "STORE_NOT_SELECTED"}, {streamT, "UNAUTHORIZED"}} {
		f, ok := next(t, c.frames)
		if !ok || f.event != "closed" || !strings.Contains(f.data, c.code) {
			t.Fatalf("revoked stream got %+v want closed %s", f, c.code)
		}
		if _, ok := next(t, c.frames); ok {
			t.Fatal("revoked stream stayed open")
		}
	}
}
