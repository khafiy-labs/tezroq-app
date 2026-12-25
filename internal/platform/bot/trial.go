package bot

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"io"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// TrialPrefix starts the /start payload of a test link.
const TrialPrefix = "test_"

// errNotReady refuses a test before Telegram sends the updates of the bot here.
var errNotReady = &api.Error{Status: 409, Code: "BOT_NOT_READY"}

func (h handler) startTrial(w http.ResponseWriter, r *http.Request) {
	code := rand.Text()
	var username string
	var until time.Time
	err := h.owner(r, true, func(tx pgx.Tx, user, org, shop string) error {
		if !h.Enabled() {
			return ErrDisabled
		}
		b, err := lock(r.Context(), tx, org, shop)
		if err != nil {
			return err
		}
		if b == nil {
			return ErrNotFound
		}
		if b.SyncedAt == nil || b.SyncError == codeRevoked || slices.Contains(b.Pending, itemWebhook) {
			return errNotReady
		}
		username = b.Username
		digest := sha256.Sum256([]byte(code))
		until, err = dbsql.New(tx).SaveBotTestLink(r.Context(), dbsql.SaveBotTestLinkParams{OrganizationID: org, StoreID: shop, Digest: digest[:], CreatedBy: user})
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	// The link gives the test mode to the first account that opens it.
	w.Header().Set("Cache-Control", "no-store")
	api.JSON(w, http.StatusOK, map[string]any{"url": "https://t.me/" + username + "?start=" + TrialPrefix + code, "expires_at": until})
}

func (h handler) trial(w http.ResponseWriter, r *http.Request) {
	var testers []dbsql.ListBotTestersRow
	var orders []dbsql.ListBotTestOrdersRow
	err := h.owner(r, false, func(tx pgx.Tx, _, org, shop string) (err error) {
		q := dbsql.New(tx)
		if testers, err = q.ListBotTesters(r.Context(), dbsql.ListBotTestersParams{OrganizationID: org, StoreID: shop}); err != nil {
			return err
		}
		orders, err = q.ListBotTestOrders(r.Context(), dbsql.ListBotTestOrdersParams{OrganizationID: org, StoreID: shop})
		return err
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"testers": append([]dbsql.ListBotTestersRow{}, testers...), "orders": append([]dbsql.ListBotTestOrdersRow{}, orders...)})
}

// endTrial makes every tester a normal buyer again. The results stay.
func (h handler) endTrial(w http.ResponseWriter, r *http.Request) {
	err := h.owner(r, true, func(tx pgx.Tx, _, org, shop string) error {
		q := dbsql.New(tx)
		return errors.Join(q.DeleteBotTestLink(r.Context(), dbsql.DeleteBotTestLinkParams{OrganizationID: org, StoreID: shop}),
			q.DeleteBotTesters(r.Context(), dbsql.DeleteBotTestersParams{OrganizationID: org, StoreID: shop}))
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, http.StatusOK, map[string]any{"testers": []any{}})
}

// AcceptTester uses the code of a test link once. It returns false for a wrong
// or expired code. Find must have set the tenant context of b in tx.
func AcceptTester(ctx context.Context, tx pgx.Tx, b *Bot, code string, user int64, name string) (bool, error) {
	digest := sha256.Sum256([]byte(code))
	q := dbsql.New(tx)
	owner, err := q.UseBotTestLink(ctx, dbsql.UseBotTestLinkParams{OrganizationID: b.org, StoreID: b.shop, Digest: digest[:]})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	err = q.SaveBotTester(ctx, dbsql.SaveBotTesterParams{OrganizationID: b.org, StoreID: b.shop, TelegramID: strconv.FormatInt(user, 10), Name: name, InvitedBy: owner})
	return err == nil, err
}

// IsTester reports whether the checkout of this Telegram account is a test.
func IsTester(ctx context.Context, tx pgx.Tx, org, shop, telegram string) (bool, error) {
	return dbsql.New(tx).IsBotTester(ctx, dbsql.IsBotTesterParams{OrganizationID: org, StoreID: shop, TelegramID: telegram})
}

// TestOrder is the result of a passed test.
type TestOrder struct {
	Telegram, Key, Currency string
	Total                   int64
	Delivery                bool
}

// SaveTestOrder keeps the result apart from the orders of the store.
func SaveTestOrder(ctx context.Context, tx pgx.Tx, org, shop string, o TestOrder) error {
	return dbsql.New(tx).SaveBotTestOrder(ctx, dbsql.SaveBotTestOrderParams{OrganizationID: org, StoreID: shop, TelegramID: o.Telegram,
		RequestKey: o.Key, TotalMinor: o.Total, Currency: o.Currency, Delivery: o.Delivery})
}

// advanceTrial changes only the isolated practice row, not the order state.
func (h handler) advanceTrial(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var in struct {
		Expected string `json:"expected_status"`
		Next     string `json:"status"`
	}
	dec := json.NewDecoder(io.LimitReader(r.Body, 4096))
	dec.DisallowUnknownFields()
	stages := map[string]string{"pending": "confirmed", "confirmed": "processing", "processing": "ready", "ready": "completed"}
	if !uuidPattern.MatchString(id) || dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF || in.Next == "" || stages[in.Expected] != in.Next {
		store.Fail(w, &api.Error{Status: 400, Code: "INVALID_FIELD"})
		return
	}
	err := h.owner(r, true, func(tx pgx.Tx, _, org, shop string) error {
		q := dbsql.New(tx)
		n, err := q.AdvanceBotTestOrder(r.Context(), dbsql.AdvanceBotTestOrderParams{OrganizationID: org, StoreID: shop, ID: id, ExpectedStatus: in.Expected, NextStatus: in.Next})
		if err != nil || n == 1 {
			return err
		}
		now, err := q.BotTestOrderStatus(r.Context(), dbsql.BotTestOrderStatusParams{OrganizationID: org, StoreID: shop, ID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if now != in.Next {
			return &api.Error{Status: 409, Code: "STALE_STATE"}
		}
		return nil
	})
	if err != nil {
		store.Fail(w, err)
		return
	}
	api.JSON(w, 200, map[string]any{"id": id, "status": in.Next})
}
