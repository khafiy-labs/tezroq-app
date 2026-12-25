package quote

import (
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"io"
	"net/http"
	"regexp"
)

func registerBuyerOffers(r chi.Router, h store.Handler) {
	for _, method := range []string{"GET", "POST"} {
		r.MethodFunc(method, "/api/v1/stores/{store_id}/quote-inquiries/{id}/offer", func(w http.ResponseWriter, r *http.Request) {
			h.SellerStatus(w, r, method == "POST", http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
				if s.StoreID == "" || s.StoreID != chi.URLParam(r, "store_id") {
					return nil, httpError(ErrNotFound)
				}
				svc := Service{Organization: s.OrganizationID, Store: s.StoreID, Actor: user}
				id := chi.URLParam(r, "id")
				if method == "GET" {
					out, err := svc.SellerOffer(r.Context(), tx, id)
					if err != nil {
						return nil, httpError(err)
					}
					methods, err := payment.Methods(r.Context(), tx, s.OrganizationID, s.StoreID)
					if err != nil {
						return nil, err
					}
					allowed := []string{}
					for _, m := range methods {
						if m.Issue == "" {
							allowed = append(allowed, m.Name)
						}
					}
					slots, configured, err := inventory.QuoteSlots(r.Context(), tx, s.OrganizationID, s.StoreID)
					if err != nil {
						return nil, err
					}
					share := ""
					if out != nil {
						share = offerLink(r, tx, s, out.ID)
					}
					shop, err := quoteShop(r.Context(), tx, s.OrganizationID, s.StoreID)
					if err != nil {
						return nil, err
					}
					return reply{"offer": out, "methods": allowed, "slots": slots, "calendar_configured": configured, "calendar_for_individual": configured && shop.MadeToOrder, "tracks_stock": shop.TracksStock, "made_to_order": shop.MadeToOrder, "share_url": share}, nil
				}
				var d OfferDraft
				dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16))
				dec.DisallowUnknownFields()
				if dec.Decode(&d) != nil || dec.Decode(new(any)) != io.EOF {
					return nil, httpError(ErrInvalid)
				}
				out, err := svc.SendOffer(r.Context(), tx, id, d)
				if err != nil {
					return nil, httpError(err)
				}
				return reply{"offer": out, "share_url": offerLink(r, tx, s, out.ID)}, nil
			})
		})
	}
	buyer := func(route string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if (route == "accept" || route == "reject") && (h.Origin == "" || r.Header.Get("Origin") != h.Origin) {
				store.Fail(w, &api.Error{Status: 403, Code: "INVALID_ORIGIN"})
				return
			}
			var body struct {
				Version int `json:"version"`
			}
			if route == "accept" || route == "reject" {
				dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
				dec.DisallowUnknownFields()
				if dec.Decode(&body) != nil || dec.Decode(new(any)) != io.EOF || body.Version < 1 {
					store.Fail(w, httpError(ErrInvalid))
					return
				}
			}
			if c, e := r.Cookie("__Host-session"); e != nil || c.Value == "" {
				store.Fail(w, bot.ErrBuyer)
				return
			}
			var out any
			err := transaction.WithinRetryableTx(r.Context(), h.DB, func(tx pgx.Tx) error {
				shop, session, err := bot.Visit(r, tx, chi.URLParam(r, "slug"))
				if errors.Is(err, pgx.ErrNoRows) {
					return ErrNotFound
				}
				if err != nil {
					return err
				}
				switch route {
				case "list":
					items, err := BuyerOffers(r.Context(), tx, shop, session)
					out = reply{"items": items}
					return err
				case "get":
					offer, err := BuyerOfferAt(r.Context(), tx, shop, session, chi.URLParam(r, "id"), false)
					out = reply{"offer": offer}
					return err
				case "reject":
					err := RejectBuyer(r.Context(), tx, shop, session, chi.URLParam(r, "id"), body.Version)
					out = reply{"status": "rejected"}
					return err
				default:
					id, err := AcceptBuyer(r.Context(), tx, shop, session, chi.URLParam(r, "id"), body.Version)
					out = reply{"order_id": id}
					return err
				}
			})
			if err != nil {
				store.Fail(w, httpError(err))
				return
			}
			api.JSON(w, 200, out)
		}
	}
	l := api.NewLimiter(64)
	r.Get("/api/v1/shop/{slug}/me/quotes", l.Wrap("quote", "RATE_LIMITED", buyer("list")))
	r.Get("/api/v1/shop/{slug}/me/quotes/{id}", l.Wrap("quote", "RATE_LIMITED", buyer("get")))
	r.Post("/api/v1/shop/{slug}/me/quotes/{id}/accept", l.Wrap("quote", "RATE_LIMITED", buyer("accept")))
	r.Post("/api/v1/shop/{slug}/me/quotes/{id}/reject", l.Wrap("quote", "RATE_LIMITED", buyer("reject")))
}

var botUsername = regexp.MustCompile(`^[A-Za-z0-9_]{5,32}$`)
var shopSlug = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$`)

// An own bot link resolves only through the active signed buyer session. A
// shared bot without a local username still exposes the offer in the app.
func offerLink(r *http.Request, tx pgx.Tx, s *login.Seller, id string) string {
	var username, slug string
	err := tx.QueryRow(r.Context(), `SELECT b.username,t.slug FROM tezroq.store_bots b JOIN tezroq.stores t ON (t.organization_id,t.id)=(b.organization_id,b.store_id) WHERE b.organization_id=$1 AND b.store_id=$2 AND b.has_main_app`, s.OrganizationID, s.StoreID).Scan(&username, &slug)
	if err != nil || !botUsername.MatchString(username) || !shopSlug.MatchString(slug) {
		return ""
	}
	return "https://t.me/" + username + "?startapp=" + slug + "_q_" + id
}
