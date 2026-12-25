package payment

import (
	"context"
	"errors"
	"log"
	"net/http"
	"regexp"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// operations names each money route in the audit log.
var operations = map[string]string{
	manual:     "payment",
	reserve:    "refund_hold",
	cancelHold: "refund_cancel",
	confirm:    "refund",
	expense:    "expense",
	reverse:    "reversal",
}

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$`)

// moneyAction runs fn like store.Handler.SellerStatus and records a refusal.
func moneyAction(w http.ResponseWriter, r *http.Request, h store.Handler, status int, operation string, fn func(pgx.Tx, string, *login.Seller) (any, error)) {
	out, err := h.SellerTx(r, true, fn)
	if err != nil {
		recordRefusal(r, h, operation, err)
		store.Fail(w, err)
		return
	}
	api.JSON(w, status, out)
}

// Failure is the answer to an error of Record for a route outside this package.
func Failure(r *http.Request, err error) error { return failure(r, err) }

// Refuse writes the answer to a refused receipt and records the refusal.
func Refuse(w http.ResponseWriter, r *http.Request, h store.Handler, err error) {
	recordRefusal(r, h, operations[manual], err)
	store.Fail(w, err)
}

// refusalReason returns the code of a refusal. It is empty for an invalid
// input, a missing session and a failure of the server. A page of another
// origin does not act for the user, so it must not write in the log.
func refusalReason(err error) string {
	var short *api.Error
	var full api.Problem
	status, code := 0, ""
	if errors.As(err, &short) {
		status, code = short.Status, short.Code
	} else if errors.As(err, &full) {
		status, code = full.Status, full.Code
	}
	if status != 403 && status != 404 && status != 409 || code == "INVALID_ORIGIN" {
		return ""
	}
	return code
}

// recordRefusal uses its own transaction, because the refused one is rolled
// back. The row belongs to the store of the session, also when the request
// names another store or the membership is gone.
func recordRefusal(r *http.Request, h store.Handler, operation string, cause error) {
	reason := refusalReason(cause)
	if reason == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
	defer cancel()
	_, err := h.SellerTx(r.WithContext(ctx), false, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		if user == "" || s.StoreID == "" {
			return nil, nil
		}
		if err := tenant.Scope(ctx, tx, s.OrganizationID, s.StoreID); err != nil {
			return nil, err
		}
		target := chi.URLParam(r, "id")
		if !uuidPattern.MatchString(target) {
			target = s.StoreID
		}
		return nil, dbsql.New(tx).AuditPaymentRefusal(ctx, dbsql.AuditPaymentRefusalParams{Operation: operation, Reason: reason, Target: target})
	})
	if err != nil {
		log.Print("payment refusal is not in the audit log")
	}
}
