package cart

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// registerReceipt mounts the proof of a transfer. Its own slots keep slow
// uploads away from the checkout and from the reads.
func registerReceipt(router chi.Router, h store.Handler) {
	const path = "/api/v1/shop/{slug}/me/orders/{id}/payment-attempts/{attempt}/receipt"
	for method, next := range map[string]func(*http.Request, store.Handler) (any, error){"POST": sendReceipt, "GET": readReceipt} {
		router.MethodFunc(method, path, api.NewLimiter(16).Wrap("checkout", "RATE_LIMITED", func(w http.ResponseWriter, r *http.Request) {
			out, err := next(r, h)
			buyerReply(w, r, out, err)
		}))
	}
}

// ownAttempt names the attempt in the path for the buyer of the session. The
// queries of the payment package find it only when both belong together.
func (s Service) ownAttempt(r *http.Request, tx pgx.Tx, telegram string) (payment.Target, error) {
	t := payment.Target{Organization: s.Scope.OrganizationID, Store: s.Scope.StoreID, Order: chi.URLParam(r, "id"), Attempt: chi.URLParam(r, "attempt")}
	buyer, err := customer.FindBuyer(r.Context(), tx, t.Organization, t.Store, telegram)
	t.Actor = buyer.UserID
	return t, err
}

func minorText(v int64) string { return strconv.FormatInt(v, 10) }

func receiptResult(a payment.Attempt) result {
	out := result{"attempt_id": a.ID, "status": a.Status, "amount_minor": minorText(a.Minor), "currency": a.Currency, "submitted_at": a.Submitted}
	if a.ReviewDue != nil {
		out["review_due_at"] = a.ReviewDue
	}
	if a.ReviewOverdue != nil {
		out["review_overdue_at"] = a.ReviewOverdue
	}
	return out
}

// sendReceipt takes one image. No transaction is open while the body arrives
// or while the storage works, so every step authorizes the buyer again.
func sendReceipt(r *http.Request, h store.Handler) (any, error) {
	if h.Origin == "" || r.Header.Get("Origin") != h.Origin {
		return nil, buyerError{status: 403, code: "INVALID_ORIGIN"}
	}
	if !strings.HasPrefix(r.Header.Get("Content-Type"), "image/") {
		return nil, buyerError{status: 422, code: "INVALID_IMAGE"}
	}
	var target payment.Target
	step := func(r *http.Request, next func(context.Context, pgx.Tx) error) error {
		return withBuyer(r, h, func(tx pgx.Tx, s Service, _ store.Shop, session login.Buyer) error {
			found, err := s.ownAttempt(r, tx, session.Telegram)
			if err != nil {
				return err
			}
			target = found
			return next(r.Context(), tx)
		})
	}
	// Refuse a wrong order or attempt before the body is read.
	if err := step(r, func(ctx context.Context, tx pgx.Tx) error {
		_, _, err := target.Receipt(ctx, tx, nil)
		return err
	}); err != nil {
		return nil, err
	}
	upload, release, err := store.ReadUpload(r, target.Actor)
	if err != nil {
		return nil, err
	}
	defer release()
	var attempt payment.Attempt
	var done bool
	if err = step(r, func(ctx context.Context, tx pgx.Tx) (err error) {
		if attempt, done, err = target.Receipt(ctx, tx, upload.Hash); err != nil || done {
			return err
		}
		return upload.Reserve(ctx, tx, target.Organization, target.Store)
	}); err != nil {
		return nil, err
	}
	if done {
		return receiptResult(attempt), nil
	}
	var fresh bool
	if err = upload.Send(r.Context(), h.Media); err == nil {
		err = step(r, func(ctx context.Context, tx pgx.Tx) (err error) {
			if attempt, fresh, err = target.Submit(ctx, tx, upload.ID, upload.Hash); err != nil || !fresh {
				return err
			}
			return upload.Keep(ctx, tx)
		})
	}
	if err != nil || !fresh {
		// The buyer may be gone already. The reservation expires without this too.
		ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 3*time.Second)
		defer cancel()
		_ = step(r.WithContext(ctx), upload.Drop)
	}
	if err != nil {
		return nil, err
	}
	if fresh {
		return created(receiptResult(attempt)), nil
	}
	return receiptResult(attempt), nil
}

// readReceipt signs temporary addresses of an own receipt.
func readReceipt(r *http.Request, h store.Handler) (any, error) {
	var target payment.Target
	var media string
	if err := withBuyer(r, h, func(tx pgx.Tx, s Service, _ store.Shop, session login.Buyer) (err error) {
		if target, err = s.ownAttempt(r, tx, session.Telegram); err == nil {
			media, err = target.Media(r.Context(), tx)
		}
		return err
	}); err != nil {
		return nil, err
	}
	return store.SensitiveMediaLinks(r.Context(), h.Media, target.Organization, target.Store, media)
}
