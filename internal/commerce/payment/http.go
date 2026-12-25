package payment

import (
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart/orders"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Sandbox pins one trusted test intent and operator outside the webhook body.
type Sandbox struct {
	Fake
	Expected Amount
}

func problem(r *http.Request, status int, code string) api.Problem {
	return api.NewProblem(r, "payment", status, code)
}
func failure(r *http.Request, err error) error {
	if transaction.Retryable(err) {
		return err
	}

	var db *pgconn.PgError
	status := 500
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrMethod):
		return problem(r, 409, "PROVIDER_REVIEW_REQUIRED")
	case errors.Is(err, ErrClosed), errors.Is(err, ErrConflict):
		status = 409
	case errors.Is(err, ErrDenied):
		status = 403
	case errors.Is(err, pgx.ErrNoRows), errors.Is(err, store.ErrNotMember), errors.Is(err, access.ErrNotMember):
		status = 404
	case errors.Is(err, ErrInvalid), errors.As(err, &db) && strings.HasPrefix(db.Code, "22"):
		status = 422
	}
	return problem(r, status, "")
}

type money struct {
	Minor    int64  `json:"amount_minor,string"`
	Currency string `json:"currency"`
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	d.DisallowUnknownFields()
	return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
}

const (
	manual     = "orders/{id}/payments"
	reserve    = "payments/{id}/refunds"
	cancelHold = "payments/{id}/refunds/cancel"
	confirm    = "payments/{id}/refunds/confirm"
	expense    = "expenses"
	reverse    = "journal/{id}/reversals"
)

// Register mounts the payment routes. Without a connection no provider has a
// callback, which is the default.
func Register(router chi.Router, h store.Handler, s Sandbox, providers ...Connection) {
	slots := api.NewLimiter(64)
	limited := func(next http.HandlerFunc) http.HandlerFunc {
		return slots.Wrap("payment", "", next)
	}
	registerMethods(router, h, limited)
	registerReviews(router, h, limited)
	registerProviders(router, h, providers, limited)
	if len(s.Secret) >= 32 {
		router.Post("/api/v1/webhooks/payments/sandbox/{merchant_ref}", limited(func(w http.ResponseWriter, r *http.Request) {
			sig, err := hex.DecodeString(r.Header.Get("X-Signature"))
			var b struct {
				money
				Order               string `json:"order_id"`
				Transaction, Status string
			}
			if err != nil || len(sig) != 32 || !decode(w, r, &b) {
				problem(r, 422, "").WriteError(w)
				return
			}
			e := Event{Amount{b.Order, b.Currency, b.Minor}, chi.URLParam(r, "merchant_ref"), b.Transaction, b.Status}
			if !s.valid(s.Expected, e, sig) {
				problem(r, 401, "").WriteError(w)
				return
			}
			var id string
			err = transaction.WithinRetryableTx(r.Context(), h.DB, func(tx pgx.Tx) error {
				var saveErr error
				id, saveErr = s.Callback(r.Context(), tx, s.Expected, e, sig)
				return saveErr
			})
			if err != nil {
				if transaction.Retryable(err) {
					problem(r, 409, "").WriteError(w)
				} else {
					failure(r, err).(api.Problem).WriteError(w)
				}
				return
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(map[string]string{"id": id})
		}))
	}
	const root = "/api/v1/stores/{store_id}/"
	for path, operation := range operations {
		router.Post(root+path, limited(func(w http.ResponseWriter, r *http.Request) {
			moneyAction(w, r, h, 201, operation, func(tx pgx.Tx, user string, seller *login.Seller) (any, error) {
				if seller.StoreID != chi.URLParam(r, "store_id") {
					return nil, failure(r, pgx.ErrNoRows)
				}
				id, err := Recorder{seller.OrganizationID, seller.StoreID, user}.write(w, r, tx, path)
				return map[string]string{"id": id}, failure(r, err)
			})
		}))
	}
	router.Get(root+"journal", limited(func(w http.ResponseWriter, r *http.Request) {
		h.SellerStatus(w, r, false, 200, func(tx pgx.Tx, user string, seller *login.Seller) (any, error) {
			if seller.StoreID != chi.URLParam(r, "store_id") {
				return nil, failure(r, pgx.ErrNoRows)
			}
			out, err := Recorder{seller.OrganizationID, seller.StoreID, user}.journal(r, tx)
			return out, failure(r, err)
		})
	}))
}

func (rec Recorder) write(w http.ResponseWriter, r *http.Request, tx pgx.Tx, path string) (string, error) {
	ctx := r.Context()
	key, id := r.Header.Get("Idempotency-Key"), chi.URLParam(r, "id")
	if !validRef(key) {
		return "", ErrInvalid
	}
	d := Disbursement{Source: key}
	switch path {
	case manual:
		var b struct {
			money
			Method, Reference string
			Confirmed         bool
			ActualReason      string `json:"actual_reason,omitempty"`
		}
		if !decode(w, r, &b) {
			return "", ErrInvalid
		}
		m := Manual{Amount{id, b.Currency, b.Minor}, b.Method, b.Reference, b.Confirmed}
		if b.ActualReason != "" {
			return rec.RecordActual(ctx, tx, key, m, b.ActualReason)
		}
		return rec.Record(ctx, tx, key, m)
	case reserve, cancelHold, confirm:
		var b struct {
			money
			Reason string
		}
		if !decode(w, r, &b) || b.Currency != "UZS" {
			return "", ErrInvalid
		}
		d.Kind, d.Payment, d.Minor, d.Reason = "refund", id, b.Minor, b.Reason
		if path == cancelHold {
			return rec.post(ctx, tx, d, cancelRefund)
		}
		if path == reserve {
			return rec.ReserveRefund(ctx, tx, d)
		}
		return rec.post(ctx, tx, d, confirmRefund)
	case expense:
		var b struct {
			money
			Branch           string `json:"branch_id"`
			Register, Reason string
		}
		if !decode(w, r, &b) || b.Branch == "" {
			return "", ErrInvalid
		}
		d.Kind, d.Branch, d.Register, d.Currency, d.Minor, d.Reason = "expense", b.Branch, b.Register, b.Currency, b.Minor, b.Reason
	case reverse:
		var b struct{ Reason string }
		if !decode(w, r, &b) {
			return "", ErrInvalid
		}
		d.Kind, d.Original, d.Reason = "reversal", id, b.Reason
	}
	return rec.Post(ctx, tx, d)
}

func (rec Recorder) journal(r *http.Request, tx pgx.Tx) (any, error) {
	ctx := r.Context()
	if err := store.Scope(ctx, tx, rec.Actor, rec.Organization, rec.Store); err != nil {
		return nil, err
	}
	m, err := access.Load(ctx, tx, rec.Organization, rec.Store, rec.Actor)
	if err != nil {
		return nil, err
	}
	if !m.Can(access.FinanceRead, access.Target{}) {
		return nil, ErrDenied
	}
	var branches []string
	if m.Permissions[access.FinanceRead] == access.ScopeBranch {
		branches = m.BranchList()
	}
	q := r.URL.Query()
	limit := 25
	if q.Has("limit") {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > 100 {
			return nil, ErrInvalid
		}
	}
	kinds := []string{} // An empty list means every kind.
	if raw := q.Get("kind"); raw != "" {
		kinds = strings.Split(raw, ",")
		for _, kind := range kinds {
			if !slices.Contains([]string{"receipt", "handover", "refund", "expense", "reversal"}, kind) {
				return nil, ErrInvalid
			}
		}
	}
	compare, direction := ">", "ASC"
	if q.Get("order") == "desc" {
		compare, direction = "<", "DESC"
	}
	// One handover may produce both an advance and a receivable entry.
	var at time.Time
	var id pgtype.UUID
	var kind, debit string
	if raw := q.Get("cursor"); raw != "" {
		parts := strings.SplitN(raw, "/", 4)
		if len(parts) != 4 {
			return nil, ErrInvalid
		}
		at, err = time.Parse(time.RFC3339Nano, parts[0])
		if err != nil || id.Scan(parts[1]) != nil {
			return nil, ErrInvalid
		}
		kind, debit = parts[2], parts[3]
	} else {
		id.Valid = true
		if direction == "DESC" {
			at = time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)
		}
	}
	order := strings.ReplaceAll(" ORDER BY created_at ?,j.source_id ?,kind ?,debit ?", "?", direction)
	rows, err := tx.Query(ctx, `SELECT source_id::text,kind,branch_id::text,created_at,currency,amount_minor::text AS amount_minor,debit,credit,order_id::text,
 (SELECT d.reason FROM tezroq.disbursements d WHERE (d.organization_id,d.store_id,d.id)=(j.organization_id,j.store_id,j.source_id)) AS reason
 FROM tezroq.journal_entries j WHERE organization_id=$1 AND store_id=$2
 AND ($3::uuid[] IS NULL OR branch_id=ANY($3))
 AND (cardinality($9::text[])=0 OR kind=ANY($9))
 AND (created_at,j.source_id,kind,debit)`+compare+`($4,$5,$6,$7)`+order+` LIMIT $8`, rec.Organization, rec.Store, branches, at, id, kind, debit, limit+1, kinds)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, pgx.RowToMap)
	if err != nil {
		return nil, err
	}
	var next any
	if len(items) > limit {
		items = items[:limit]
		last := items[limit-1]
		next = strings.Join([]string{last["created_at"].(time.Time).UTC().Format(time.RFC3339Nano), last["source_id"].(string), last["kind"].(string), last["debit"].(string)}, "/")
	}
	ids := []string{}
	for _, item := range items {
		if id, ok := item["order_id"].(string); ok {
			ids = append(ids, id)
		}
	}
	numbers, err := orders.Numbers(ctx, tx, rec.Organization, rec.Store, ids)
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		item["order_number"] = nil
		if id, ok := item["order_id"].(string); ok {
			item["order_number"] = numbers[id]
		}
	}
	return map[string]any{"items": items, "next_cursor": next}, nil
}
