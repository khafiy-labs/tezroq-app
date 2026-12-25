package cart

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// settlement is the answer after a receipt for an order that the buyer has.
type settlement struct {
	Payment   string `json:"payment_id"`
	Remaining int64  `json:"remaining_minor,string"`
	Completed bool   `json:"completed"`
}

// SettleOrder records the money that the member confirmed for an order that the
// buyer already has. It does not complete the order, so that a failure of the
// completion cannot roll the receipt back. The same key returns the same receipt.
func (s Service) SettleOrder(ctx context.Context, t pgx.Tx, actor, key string, m payment.Manual) (settlement, error) {
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	if err := store.Scope(ctx, t, actor, org, shop); err != nil {
		return settlement{}, err
	}
	member, err := access.Load(ctx, t, org, shop, actor)
	if err != nil {
		return settlement{}, err
	}
	order, err := dbsql.New(t).LockOrder(ctx, dbsql.LockOrderParams{OrganizationID: org, StoreID: shop, ID: m.Order})
	if err != nil {
		return settlement{}, err
	}
	if !member.Can(access.OrderUpdate, access.Target{BranchID: order.BranchID}) {
		return settlement{}, payment.ErrDenied
	}
	if order.Status != "completed" {
		states, err := s.orderProgress(ctx, t, []string{m.Order}, nil)
		if err != nil {
			return settlement{}, err
		}
		if !states[m.Order].settles() {
			return settlement{}, payment.ErrConflict
		}
	}
	out := settlement{Completed: order.Status == "completed"}
	out.Payment, err = payment.Recorder{Organization: org, Store: shop, Actor: actor}.Record(ctx, t, key, m)
	if err != nil {
		return settlement{}, err
	}
	summary, err := payment.OrderSummary(ctx, t, org, shop, m.Order)
	out.Remaining = summary.Remaining
	return out, err
}

// CompleteSettled completes a paid order after its receipt. The receipt gives
// the key of the transition, and an order that is already completed is a success.
func (s Service) CompleteSettled(ctx context.Context, t pgx.Tx, actor, id, receipt string) (int, error) {
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	if err := store.Scope(ctx, t, actor, org, shop); err != nil {
		return 0, err
	}
	q := dbsql.New(t)
	order, err := q.LockOrder(ctx, dbsql.LockOrderParams{OrganizationID: org, StoreID: shop, ID: id})
	if err != nil {
		return 0, err
	}
	if order.Status == "completed" {
		return 200, nil
	}
	current, err := q.GetOrder(ctx, dbsql.GetOrderParams{OrganizationID: org, StoreID: shop, ID: id})
	if err != nil {
		return 0, err
	}
	facts, err := s.loadFacts(ctx, t, id)
	if err != nil {
		return 0, err
	}
	return s.TransitionOrder(ctx, t, actor, "payment/"+receipt, Transition{OrderID: id, Status: "completed", Reason: "payment_received", ExpectedVersion: current.Version}, facts)
}

func (s Service) settle(w http.ResponseWriter, r *http.Request, h store.Handler) {
	var b struct {
		Minor             int64 `json:"amount_minor,string"`
		Currency          string
		Method, Reference string
		Confirmed         bool
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<14))
	d.DisallowUnknownFields()
	if d.Decode(&b) != nil || d.Decode(new(any)) != io.EOF {
		problem(r, 422, "").WriteError(w)
		return
	}
	id, key := chi.URLParam(r, "id"), r.Header.Get("Idempotency-Key")
	scoped := func(seller *login.Seller) Service {
		s.Scope = Scope{OrganizationID: seller.OrganizationID, StoreID: seller.StoreID}
		return s
	}
	out, err := h.SellerTx(r, true, func(tx pgx.Tx, user string, seller *login.Seller) (any, error) {
		if seller.StoreID != chi.URLParam(r, "store_id") {
			return nil, payment.Failure(r, pgx.ErrNoRows)
		}
		done, err := scoped(seller).SettleOrder(r.Context(), tx, user, key, payment.Manual{
			Amount: payment.Amount{Order: id, Currency: b.Currency, Minor: b.Minor}, Method: b.Method, Reference: b.Reference, Confirmed: b.Confirmed})
		return done, payment.Failure(r, err)
	})
	if err != nil {
		payment.Refuse(w, r, h, err)
		return
	}
	done := out.(settlement)
	if !done.Completed && done.Remaining == 0 {
		// The receipt is committed. From here a failure only leaves the order open.
		_, err = h.SellerTx(r, true, func(tx pgx.Tx, user string, seller *login.Seller) (any, error) {
			status, err := scoped(seller).CompleteSettled(r.Context(), tx, user, id, done.Payment)
			return nil, failure(r, status, err)
		})
		if done.Completed = err == nil; err != nil {
			log.Print("a paid order is not completed")
		}
	}
	api.JSON(w, 200, done)
}
