package policy

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

const maxDeliveryRate = 999_999_999_999_999

var rateDigits = regexp.MustCompile("^(0|[1-9][0-9]{0,14})$")
var revisionPattern = regexp.MustCompile("^[0-9a-f]{64}$")

type deliveryRate struct {
	Kind        string `json:"kind"`
	Revision    string `json:"revision"`
	AmountMinor string `json:"amount_minor,omitempty"`
}

func readDeliveryRate(raw []byte) deliveryRate {
	digest := sha256.Sum256(raw)
	out := deliveryRate{Kind: "unset", Revision: hex.EncodeToString(digest[:])}
	if !DeliveryRatesAvailable(raw) {
		return out
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil {
		return out
	}
	if len(fields) == 1 {
		for key, value := range fields {
			if strings.EqualFold(key, "flat") {
				var amount int64
				if json.Unmarshal(value, &amount) == nil && amount >= 0 {
					out.Kind = "flat"
					out.AmountMinor = strconv.FormatInt(amount, 10)
					return out
				}
			}
		}
	}
	out.Kind = "advanced"
	return out
}

type rateChange struct {
	Revision string `json:"expected_revision"`
	Amount   string `json:"amount_minor"`
}

func registerDeliveryRate(router chi.Router, h store.Handler, slots api.Limiter) {
	router.Put("/api/v1/stores/{store_id}/sales-policy/v2/delivery-rate", slots.Wrap("policy", "", func(w http.ResponseWriter, r *http.Request) {
		h.SellerStatus(w, r, true, http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
			ctx := r.Context()
			if s.StoreID != chi.URLParam(r, "store_id") {
				return nil, api.NewProblem(r, "policy", 404, "")
			}
			if err := store.Active(ctx, tx, user, s, access.StoreSettingsUpdate); err != nil {
				return nil, err
			}
			var c rateChange
			d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
			d.DisallowUnknownFields()
			if d.Decode(&c) != nil || d.Decode(new(any)) != io.EOF {
				return nil, api.NewProblem(r, "policy", 400, "INVALID_JSON")
			}
			e := editor{r: r, tx: tx, org: s.OrganizationID, shop: s.StoreID, user: user}
			return e.setDeliveryRate(ctx, c)
		})
	}))
}

func (e editor) setDeliveryRate(ctx context.Context, c rateChange) (any, error) {
	if !revisionPattern.MatchString(c.Revision) {
		return nil, e.invalid("expected_revision")
	}
	amount, err := strconv.ParseInt(c.Amount, 10, 64)
	if err != nil || !rateDigits.MatchString(c.Amount) || amount > maxDeliveryRate {
		return nil, e.invalid("amount_minor")
	}
	// Serialize with checkout, sale-state and quote activation.
	if _, err = store.LockSales(ctx, e.tx, e.org, e.shop); err != nil {
		return nil, err
	}
	q := dbsql.New(e.tx)
	row, err := q.GetCheckoutStore(ctx, dbsql.GetCheckoutStoreParams{OrganizationID: e.org, ID: e.shop})
	if err != nil {
		return nil, err
	}
	current := readDeliveryRate(row.DeliveryRates)
	if current.Kind == "flat" && current.AmountMinor == c.Amount {
		return e.view(ctx)
	}
	if current.Revision != c.Revision {
		return nil, api.NewProblem(e.r, "policy", 409, "STALE_DELIVERY_RATE")
	}
	if current.Kind == "advanced" {
		return nil, api.NewProblem(e.r, "policy", 409, "ADVANCED_DELIVERY_RATE")
	}
	raw, _ := json.Marshal(map[string]int64{"Flat": amount})
	if n, err := q.SetDeliveryRate(ctx, dbsql.SetDeliveryRateParams{OrganizationID: e.org, StoreID: e.shop, Rates: raw}); err != nil {
		return nil, err
	} else if n != 1 {
		return nil, api.NewProblem(e.r, "policy", 404, "")
	}
	return e.view(ctx)
}
