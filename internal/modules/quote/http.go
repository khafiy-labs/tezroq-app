package quote

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

type reply map[string]any
type created reply

func (created) HTTPStatus() int { return http.StatusCreated }

// apiError writes the module's error body.
type apiError struct {
	status int
	code   string
}

func (e apiError) Error() string { return e.code }
func (e apiError) WriteError(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(e.status)
	_ = json.NewEncoder(w).Encode(reply{"error": reply{"code": e.code}})
}

func httpError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, ErrNotFound):
		return apiError{404, "QUOTE_NOT_FOUND"}
	case errors.Is(err, ErrDenied), errors.Is(err, store.ErrNotMember):
		return apiError{403, "FORBIDDEN"}
	case errors.Is(err, ErrInvalid):
		return apiError{422, "INVALID_QUOTE"}
	case errors.Is(err, ErrStale):
		return apiError{409, "QUOTE_VERSION_STALE"}
	case errors.Is(err, ErrExpired):
		return apiError{409, "QUOTE_EXPIRED"}
	}
	return err
}

// Register mounts the seller quote and production routes.
func Register(router chi.Router, h store.Handler) {
	for _, route := range []string{"POST quotes", "GET quotes/{id}", "POST quotes/{id}/versions", "POST quotes/{id}/accept", "POST quotes/{id}/reject", "POST production-tasks/{id}/transitions"} {
		method, path, _ := strings.Cut(route, " ")
		router.MethodFunc(method, "/api/v1/stores/{store_id}/"+path, func(w http.ResponseWriter, r *http.Request) {
			h.SellerStatus(w, r, method != "GET", http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				if s.StoreID == "" || s.StoreID != chi.URLParam(r, "store_id") {
					return nil, apiError{404, "STORE_NOT_FOUND"}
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
						return nil, apiError{422, "INVALID_QUOTE"}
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
					order, err := svc.Accept(ctx, tx, id, b.Version)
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
