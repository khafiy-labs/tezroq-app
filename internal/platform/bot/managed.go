package bot

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const ManagedPrefix = "manage_"

var (
	managedUsername       = regexp.MustCompile(`^[A-Za-z0-9_]{2,29}[Bb][Oo][Tt]$`)
	managedCode           = regexp.MustCompile(`^[A-Z2-7]{26}$`)
	errManagedPending     = &api.Error{Status: 409, Code: "MANAGED_PENDING"}
	errManagedExpired     = &api.Error{Status: 409, Code: "MANAGED_EXPIRED"}
	errManagedUnavailable = &api.Error{Status: 503, Code: "MANAGED_UNAVAILABLE"}
	errUsernameTaken      = &api.Error{Status: 409, Code: "USERNAME_TAKEN"}
)

func (s *Service) ManagedEnabled() bool {
	if !s.Enabled() || !tokenPattern.MatchString(s.ManagedToken) || s.Shared <= 0 {
		return false
	}
	id, _, _ := strings.Cut(s.ManagedToken, ":")
	return ParseID(id) == s.Shared
}

func (h handler) registerManaged(r chi.Router, path string) {
	slots := api.NewLimiter(8)
	r.Get(path+"/managed", slots.Wrap("managed-bot", "BOTS_BUSY", h.managedStatus))
	r.Get(path+"/managed/username", slots.Wrap("managed-bot", "BOTS_BUSY", h.managedUsername))
	r.Post(path+"/managed", slots.Wrap("managed-bot", "BOTS_BUSY", h.managedStart))
	r.Delete(path+"/managed", slots.Wrap("managed-bot", "BOTS_BUSY", h.managedCancel))
	r.Post(path+"/managed/confirm", slots.Wrap("managed-bot", "BOTS_BUSY", h.managedConfirm))
}

// ManagedRequest never contains a token or a stored code. The initial link
// is returned once to the authenticated store owner only.
type ManagedRequest struct {
	ID                string    `json:"id"`
	State             string    `json:"state"`
	SuggestedUsername string    `json:"suggested_username"`
	CandidateID       string    `json:"candidate_id,omitempty"`
	CandidateUsername string    `json:"candidate_username,omitempty"`
	Expires           time.Time `json:"expires_at"`
	Link              string    `json:"link,omitempty"`
}

func managedRequest(ctx context.Context, tx pgx.Tx, user, org, shop string, write bool) (*ManagedRequest, error) {
	var out ManagedRequest
	query := `SELECT id::text,CASE WHEN expires_at<=clock_timestamp() AND state NOT IN ('connected','cancelled') THEN 'expired' ELSE state END,
 suggested_username,coalesce(candidate_id::text,''),coalesce(candidate_username,''),expires_at
 FROM tezroq.managed_bot_requests WHERE organization_id=$1 AND store_id=$2 AND owner_id=$3`
	if write {
		query += " FOR UPDATE"
	}
	err := tx.QueryRow(ctx, query, org, shop, user).Scan(&out.ID, &out.State, &out.SuggestedUsername, &out.CandidateID, &out.CandidateUsername, &out.Expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (h handler) managedStatus(w http.ResponseWriter, r *http.Request) {
	var out *ManagedRequest
	err := h.owner(r, false, func(tx pgx.Tx, user, org, shop string) (err error) {
		if !h.ManagedEnabled() {
			return nil
		}
		out, err = managedRequest(r.Context(), tx, user, org, shop, false)
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	api.JSON(w, http.StatusOK, map[string]any{"enabled": h.ManagedEnabled(), "request": out})
}

// managedUsername tells the owner whether a username looks free. Telegram
// decides at the creation, because another person can take it before that.
func (h handler) managedUsername(w http.ResponseWriter, r *http.Request) {
	err := h.owner(r, false, func(pgx.Tx, string, string, string) error {
		if !h.ManagedEnabled() {
			return errManagedUnavailable
		}
		return nil
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	name := strings.TrimPrefix(strings.TrimSpace(r.URL.Query().Get("username")), "@")
	status := "invalid"
	if managedUsername.MatchString(name) {
		status = string(integrations.CheckUsername(r.Context(), h.Transport, name))
	}
	w.Header().Set("Cache-Control", "no-store")
	api.JSON(w, http.StatusOK, map[string]string{"username": name, "status": status})
}

func (h handler) managedStart(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	// Authorize before any manager API call.
	err := h.owner(r, true, func(tx pgx.Tx, user, org, shop string) error {
		if !h.ManagedEnabled() {
			return errManagedUnavailable
		}
		old, err := Load(ctx, tx, org, shop)
		if err != nil {
			return err
		}
		if old != nil {
			return errInUse
		}
		prev, err := managedRequest(ctx, tx, user, org, shop, false)
		if err == nil && prev != nil && (prev.State == "awaiting" || prev.State == "ready" || prev.State == "candidate") {
			return errManagedPending
		}
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	var in struct {
		Name     string `json:"name"`
		Username string `json:"username"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF {
		store.Fail(w, &api.Error{Status: 400, Code: "INVALID_JSON"})
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	in.Username = strings.TrimPrefix(strings.TrimSpace(in.Username), "@")
	if utf8.RuneCountInString(in.Name) < 1 || utf8.RuneCountInString(in.Name) > 64 || strings.ContainsFunc(in.Name, unicode.IsControl) {
		store.Fail(w, invalid("name"))
		return
	}
	if !managedUsername.MatchString(in.Username) {
		store.Fail(w, invalid("username"))
		return
	}
	manager, err := h.client(h.ManagedToken).Me(ctx)
	if err != nil || manager.ID != h.Shared || !manager.IsBot || !manager.CanManageBots || !usernamePattern.MatchString(manager.Username) {
		store.Fail(w, errManagedUnavailable)
		return
	}
	// An unknown answer does not stop the owner. Telegram checks the name again.
	if integrations.CheckUsername(ctx, h.Transport, in.Username) == integrations.UsernameTaken {
		store.Fail(w, errUsernameTaken)
		return
	}
	// The link holds the proof. Its first private sender owns the request.
	// Older API versions used the other digest, so it only stays unique.
	link, proof := rand.Text(), rand.Text()
	linkHash, proofHash := sha256.Sum256([]byte(link)), sha256.Sum256([]byte(proof))
	var raw [4]byte
	if _, err = rand.Read(raw[:]); err != nil {
		store.Fail(w, err)
		return
	}
	buttonID := int32(binary.BigEndian.Uint32(raw[:]) & 0x7fffffff)
	if buttonID == 0 {
		buttonID = 1
	}
	var out *ManagedRequest
	err = h.owner(r, true, func(tx pgx.Tx, user, org, shop string) error {
		if old, err := Load(ctx, tx, org, shop); err != nil {
			return err
		} else if old != nil {
			return errInUse
		}
		tag, err := tx.Exec(ctx, `INSERT INTO tezroq.managed_bot_requests(organization_id,store_id,owner_id,manager_id,request_id,link_digest,proof_digest,suggested_name,suggested_username)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
 ON CONFLICT(organization_id,store_id) DO UPDATE SET id=gen_random_uuid(),owner_id=EXCLUDED.owner_id,manager_id=EXCLUDED.manager_id,
 request_id=EXCLUDED.request_id,link_digest=EXCLUDED.link_digest,proof_digest=EXCLUDED.proof_digest,suggested_name=EXCLUDED.suggested_name,
 suggested_username=EXCLUDED.suggested_username,state='awaiting',issued_at=clock_timestamp(),expires_at=clock_timestamp()+interval '15 minutes',
 sender_id=NULL,verified_at=NULL,candidate_id=NULL,candidate_username=NULL
 WHERE tezroq.managed_bot_requests.state IN ('cancelled','connected') OR tezroq.managed_bot_requests.expires_at<=clock_timestamp()`, org, shop, user, h.Shared, buttonID, linkHash[:], proofHash[:], in.Name, in.Username)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errManagedPending
		}
		out, err = managedRequest(ctx, tx, user, org, shop, false)
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	out.Link = "https://t.me/" + manager.Username + "?start=" + ManagedPrefix + proof
	w.Header().Set("Cache-Control", "no-store")
	api.JSON(w, http.StatusCreated, map[string]any{"enabled": true, "request": out})
}

var usernamePattern = regexp.MustCompile(`^[A-Za-z0-9_]{5,32}$`)

func (h handler) managedCancel(w http.ResponseWriter, r *http.Request) {
	err := h.owner(r, true, func(tx pgx.Tx, user, org, shop string) error {
		_, err := tx.Exec(r.Context(), `UPDATE tezroq.managed_bot_requests SET state='cancelled'
 WHERE organization_id=$1 AND store_id=$2 AND owner_id=$3 AND state IN ('awaiting','ready','candidate')`, org, shop, user)
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"enabled": h.ManagedEnabled(), "request": nil})
}

func (h handler) managedConfirm(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var in struct {
		ID    string `json:"id"`
		BotID string `json:"bot_id"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF || !uuidPattern.MatchString(in.ID) || ParseID(in.BotID) == 0 {
		store.Fail(w, invalid("request"))
		return
	}
	var candidate *ManagedRequest
	var b *Bot
	var org, shop string
	check := func(tx pgx.Tx, user, o, s string) error {
		org, shop = o, s
		if !h.ManagedEnabled() {
			return errManagedUnavailable
		}
		var err error
		candidate, err = managedRequest(ctx, tx, user, o, s, true)
		if err != nil {
			return err
		}
		if candidate == nil || candidate.ID != in.ID || candidate.CandidateID != in.BotID {
			return errManagedExpired
		}
		b, err = Load(ctx, tx, o, s)
		if err != nil {
			return err
		}
		if candidate.State == "connected" && b != nil && b.ID == in.BotID {
			return h.Describe(ctx, tx, b)
		}
		if candidate.State != "candidate" {
			return errManagedExpired
		}
		if b != nil {
			return errInUse
		}
		return nil
	}
	err := h.owner(r, true, check)
	if err != nil {
		store.Fail(w, err)
		return
	}
	if b != nil {
		api.JSON(w, http.StatusOK, h.View(ctx, b))
		return
	}
	// Only a matched, unexpired candidate plus an explicit owner confirmation
	// permits a read of the token. No external call occurs inside a DB retry.
	token, err := h.client(h.ManagedToken).ManagedToken(ctx, ParseID(in.BotID))
	if err != nil {
		store.Fail(w, refusal(err))
		return
	}
	found, err := h.Inspect(ctx, token)
	if err != nil {
		store.Fail(w, err)
		return
	}
	if found.info.ID != ParseID(in.BotID) || !strings.EqualFold(found.info.Username, candidate.CandidateUsername) || found.live.used() {
		store.Fail(w, errInUse)
		return
	}
	var connected bool
	err = h.owner(r, true, func(tx pgx.Tx, user, o, s string) error {
		connected = false
		if err := check(tx, user, o, s); err != nil {
			return err
		}
		if b != nil {
			return nil
		}
		if !strings.EqualFold(found.info.Username, candidate.CandidateUsername) {
			return errManagedExpired
		}
		if _, err := h.Connect(ctx, tx, o, s, found, Choice{OnlyEmpty: true, Texts: true, Photo: true}); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `UPDATE tezroq.managed_bot_requests SET state='connected'
 WHERE organization_id=$1 AND store_id=$2 AND owner_id=$3 AND id=$4 AND state='candidate'`, o, s, user, in.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errManagedExpired
		}
		connected = true
		return nil
	})
	if err == nil && connected {
		b, err = h.Push(ctx, org, shop, false)
	}
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, h.View(ctx, b))
}

type ManagedButton struct {
	RequestID      int32
	Name, Username string
}

// ManagedProof binds the first private sender of the code to the request.
func (s *Service) ManagedProof(ctx context.Context, tx pgx.Tx, code string, sender int64) (*ManagedButton, error) {
	if !s.ManagedEnabled() || !managedCode.MatchString(code) || sender <= 0 {
		return nil, nil
	}
	d := sha256.Sum256([]byte(code))
	var out ManagedButton
	err := tx.QueryRow(ctx, `SELECT request_id,suggested_name,suggested_username FROM tezroq.managed_prove($1,$2,$3)`, s.Shared, d[:], sender).Scan(&out.RequestID, &out.Name, &out.Username)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// ManagedCandidate is called only from a verified manager webhook, never
// using generic managed_bot update or arbitrary username lookup.
func (s *Service) ManagedCandidate(ctx context.Context, tx pgx.Tx, sender, id int64, name string, at int64, request int32) (bool, error) {
	if !s.ManagedEnabled() || sender <= 0 || id <= 0 || id == s.Shared || !managedUsername.MatchString(name) {
		return false, nil
	}
	var ok bool
	err := tx.QueryRow(ctx, `SELECT tezroq.managed_candidate($1,$2,$3,$4,$5,$6)`, s.Shared, sender, id, name, at, request).Scan(&ok)
	return ok, err
}

// ManagedChanged can only invalidate a conflicting pending candidate. The
// generic update is never a creation proof and never changes connected bots.
func (s *Service) ManagedChanged(ctx context.Context, tx pgx.Tx, id, creator int64) error {
	if !s.ManagedEnabled() || id <= 0 || creator <= 0 {
		return nil
	}
	_, err := tx.Exec(ctx, `SELECT tezroq.managed_invalidate($1,$2,$3)`, s.Shared, id, creator)
	return err
}

// The Bot API uses numeric user IDs, not OIDC sub. No user-provided ID is
// accepted to bind the Telegram sender. A matching proof and verified
// private service message are the only source.
func (b ManagedButton) Keyboard() map[string]any {
	return map[string]any{"keyboard": [][]map[string]any{{{"text": "Botni yaratish / Создать бота", "request_managed_bot": map[string]any{
		"request_id": b.RequestID, "suggested_name": b.Name, "suggested_username": b.Username,
	}}}}, "resize_keyboard": true, "one_time_keyboard": true}
}
