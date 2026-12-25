package quote

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type reply map[string]any
type created reply

func (created) HTTPStatus() int { return http.StatusCreated }

func httpError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrNotFound):
		return &api.Error{Status: 404, Code: "QUOTE_NOT_FOUND"}
	case errors.Is(err, ErrDenied), errors.Is(err, store.ErrNotMember):
		return &api.Error{Status: 403, Code: "FORBIDDEN"}
	case errors.Is(err, customer.ErrPhone):
		return &api.Error{Status: 422, Code: "INVALID_PHONE", Field: "phone"}
	case errors.Is(err, ErrInvalid):
		return &api.Error{Status: 422, Code: "INVALID_QUOTE"}
	case errors.Is(err, store.ErrClosed):
		return &api.Error{Status: 409, Code: "STORE_CLOSED"}
	case errors.Is(err, ErrOffers):
		return &api.Error{Status: 409, Code: "OFFERS_CLOSED"}
	case errors.Is(err, ErrUnavailable):
		return &api.Error{Status: 409, Code: "ORDER_UNAVAILABLE"}
	case errors.Is(err, ErrStale):
		return &api.Error{Status: 409, Code: "QUOTE_VERSION_STALE"}
	case errors.Is(err, ErrBuyerConsent):
		return &api.Error{Status: 409, Code: "BUYER_CONSENT_REQUIRED"}
	case errors.Is(err, inventory.ErrCapacity):
		return &api.Error{Status: 409, Code: "CAPACITY_UNAVAILABLE"}
	case errors.Is(err, inventory.ErrStock):
		return &api.Error{Status: 409, Code: "INSUFFICIENT_STOCK"}
	case errors.Is(err, ErrExpired):
		return &api.Error{Status: 409, Code: "QUOTE_EXPIRED"}
	}
	return err
}

// Register mounts the seller quote and production routes.
func Register(router chi.Router, h store.Handler) {
	registerBuyerOffers(router, h)
	for _, route := range []string{"POST quotes", "GET quotes/{id}", "POST quotes/{id}/versions", "POST quotes/{id}/accept", "POST quotes/{id}/reject", "POST production-tasks/{id}/transitions"} {
		method, path, _ := strings.Cut(route, " ")
		router.MethodFunc(method, "/api/v1/stores/{store_id}/"+path, func(w http.ResponseWriter, r *http.Request) {
			h.SellerStatus(w, r, method != "GET", http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				if s.StoreID == "" || s.StoreID != chi.URLParam(r, "store_id") {
					return nil, &api.Error{Status: 404, Code: "STORE_NOT_FOUND"}
				}
				svc := Service{Organization: s.OrganizationID, Store: s.StoreID, Actor: user}
				ctx, id := r.Context(), chi.URLParam(r, "id")
				var b struct {
					Warehouse string `json:"warehouse_id"`
					Contact   string `json:"contact"`
					Request   string `json:"request"`
					Expected  int    `json:"expected_version"`
					Version   int    `json:"version"`
					Status    string `json:"status"`
					Reason    string `json:"reason"`
					Offer
				}
				if method == "POST" {
					d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16))
					d.DisallowUnknownFields()
					if d.Decode(&b) != nil || d.Decode(new(any)) != io.EOF {
						return nil, &api.Error{Status: 422, Code: "INVALID_QUOTE"}
					}
				}
				switch route {
				case "POST quotes":
					id, err := svc.Request(ctx, tx, b.Warehouse, b.Contact, b.Request)
					return created{"id": id}, httpError(err)
				case "GET quotes/{id}":
					q, err := svc.Get(ctx, tx, id)
					return q, httpError(err)
				case "POST quotes/{id}/versions":
					v, err := svc.Quote(ctx, tx, id, b.Expected, b.Offer)
					return created{"id": id, "version": v}, httpError(err)
				case "POST quotes/{id}/accept":
					order, err := svc.SellerAccept(ctx, tx, id, b.Version)
					return reply{"id": id, "order_id": order}, httpError(err)
				case "POST quotes/{id}/reject":
					return reply{"id": id}, httpError(svc.Reject(ctx, tx, id, b.Expected))
				default:
					return reply{"id": id}, httpError(svc.Production(ctx, tx, id, b.Expected, b.Status, b.Reason))
				}
			})
		})
	}
}
