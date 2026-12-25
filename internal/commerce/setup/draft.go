package setup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"reflect"
	"slices"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/organization"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

// typed is the draft: what the owner typed in the flow and did not finish.
type typed struct {
	// Key is the Idempotency-Key for the creation of the store. Only a saved
	// draft of an account without a store has it.
	Key      string             `json:"key,omitempty"`
	Sections map[string]section `json:"sections"`
}

type section struct {
	Version int64           `json:"version"`
	Values  json.RawMessage `json:"values"`
	// Product is the product that the request_key of the values created.
	Product string `json:"product_id,omitempty"`
}

// edit is one save. It replaces the values of one section.
type edit struct {
	Section  string          `json:"section"`
	Expected *int64          `json:"expected_version"`
	Values   json.RawMessage `json:"values"`
}

// registerDraft mounts the draft of the account and the draft of a store.
func registerDraft(router chi.Router, h store.Handler) {
	slots := api.NewLimiter(64)
	mount := func(path string, h store.Handler, open func(e editor, s *login.Seller, write bool) (editor, error)) {
		for _, method := range []string{http.MethodGet, http.MethodPut} {
			write := method == http.MethodPut
			router.MethodFunc(method, path, slots.Wrap("setup", "", func(w http.ResponseWriter, r *http.Request) {
				h.SellerStatus(w, r, write, http.StatusOK, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
					e, err := open(editor{r: r, tx: tx, user: user}, s, write)
					if err != nil {
						return nil, err
					}
					if write {
						if err := e.saveTyped(w); err != nil {
							return nil, err
						}
					}
					return e.typed(r.Context())
				})
			}))
		}
	}
	mount("/api/v1/setup/draft", h.AnyStore(), editor.account)
	mount("/api/v1/stores/{store_id}/setup/draft", h, editor.ownStore)
}

// account opens the draft of an account that can still create a store.
func (e editor) account(s *login.Seller, write bool) (editor, error) {
	if !write {
		return e, nil
	}
	ctx := e.r.Context()
	user, err := login.EnsureUser(ctx, e.tx, *s)
	if err != nil {
		return e, err
	}
	e.user = user
	if err := tenant.Actor(ctx, e.tx, user); err != nil {
		return e, err
	}
	// The creation of the store takes the same lock, so no save can come
	// between the creation and the move of the draft.
	const none = "00000000-0000-0000-0000-000000000000"
	return e, organization.CheckLimit(ctx, e.tx, user, none)
}

// ownStore opens the draft of a store for its owner. A platform admin with
// support access is not an owner.
func (e editor) ownStore(s *login.Seller, write bool) (editor, error) {
	ctx := e.r.Context()
	e.org, e.shop = s.OrganizationID, s.StoreID
	if e.shop != chi.URLParam(e.r, "store_id") {
		return e, e.problem(http.StatusNotFound, "")
	}
	if err := store.Active(ctx, e.tx, e.user, s, access.StoreSettingsUpdate); err != nil {
		return e, err
	}
	member, err := access.Load(ctx, e.tx, e.org, e.shop, e.user)
	if err != nil {
		return e, err
	}
	if member.Role != "owner" || member.Support {
		return e, e.problem(http.StatusForbidden, "")
	}
	if !write {
		return e, nil
	}
	_, err = dbsql.New(e.tx).HoldOpenSetup(ctx, dbsql.HoldOpenSetupParams{OrganizationID: e.org, StoreID: e.shop})
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err = e.load(ctx); err == nil {
			err = e.problem(http.StatusConflict, "SETUP_COMPLETED")
		}
	}
	return e, err
}

// place is the store of the draft, or nil for the draft of the account.
func (e editor) place() (org, shop *string) {
	if e.shop == "" {
		return nil, nil
	}
	return &e.org, &e.shop
}

func (e editor) typed(ctx context.Context) (typed, error) {
	out := typed{Sections: map[string]section{}}
	q := dbsql.New(e.tx)
	if e.user != "" {
		org, shop := e.place()
		row, err := q.GetOpeningDraft(ctx, dbsql.GetOpeningDraftParams{UserID: e.user, OrganizationID: org, StoreID: shop})
		if err == nil {
			err = json.Unmarshal(row.Sections, &out.Sections)
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return out, err
		}
		if shop == nil {
			out.Key = row.CreationKey
		}
	}
	for name := range contents {
		if out.Sections[name].Values == nil {
			out.Sections[name] = section{Values: json.RawMessage("{}")}
		}
	}
	if e.shop == "" {
		return out, nil
	}
	product := out.Sections[stepProduct]
	var values productValues
	if err := json.Unmarshal(product.Values, &values); err != nil || values.RequestKey == nil {
		return out, err
	}
	id, err := q.FindRequestedProduct(ctx, dbsql.FindRequestedProductParams{OrganizationID: e.org, StoreID: e.shop, Key: *values.RequestKey})
	if errors.Is(err, pgx.ErrNoRows) {
		return out, nil
	}
	product.Product = id
	out.Sections[stepProduct] = product
	return out, err
}

// saveTyped replaces the values of one section if nobody saved a newer version.
func (e editor) saveTyped(w http.ResponseWriter) error {
	var in edit
	d := json.NewDecoder(http.MaxBytesReader(w, e.r.Body, 40<<10))
	d.DisallowUnknownFields()
	if err := d.Decode(&in); err != nil || d.Decode(new(any)) != io.EOF {
		var large *http.MaxBytesError
		if errors.As(err, &large) {
			return e.problem(http.StatusRequestEntityTooLarge, "DRAFT_TOO_LARGE")
		}
		return e.problem(http.StatusBadRequest, "INVALID_JSON")
	}
	rule, ok := contents[in.Section]
	switch {
	case !ok:
		return e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", "section")
	case in.Expected == nil:
		return e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", "expected_version")
	case len(in.Values) > rule.limit:
		return e.problem(http.StatusRequestEntityTooLarge, "DRAFT_TOO_LARGE")
	}
	// The error names only the known fields, because a value can be a secret.
	next := rule.empty()
	d = json.NewDecoder(bytes.NewReader(in.Values))
	d.DisallowUnknownFields()
	if len(in.Values) == 0 || in.Values[0] != '{' || d.Decode(next) != nil {
		return e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", "values")
	}
	var c checker
	next.check(&c)
	if len(c.wrong) > 0 {
		slices.Sort(c.wrong)
		return e.problem(http.StatusUnprocessableEntity, "INVALID_FIELD", slices.Compact(c.wrong)...)
	}
	ctx, q := e.r.Context(), dbsql.New(e.tx)
	org, shop := e.place()
	if err := q.AddOpeningDraft(ctx, dbsql.AddOpeningDraftParams{UserID: e.user, OrganizationID: org, StoreID: shop}); err != nil {
		return err
	}
	row, err := q.LockOpeningDraft(ctx, dbsql.LockOpeningDraftParams{UserID: e.user, OrganizationID: org, StoreID: shop})
	if err != nil {
		return err
	}
	saved := map[string]section{}
	if err := json.Unmarshal(row.Sections, &saved); err != nil {
		return err
	}
	now, before := saved[in.Section], rule.empty()
	if now.Values != nil {
		if err := json.Unmarshal(now.Values, before); err != nil {
			return err
		}
	}
	// A repeated request after a lost answer changes nothing.
	if now.Version >= *in.Expected && reflect.DeepEqual(before, next) {
		return nil
	}
	if now.Version != *in.Expected {
		return e.problem(http.StatusConflict, "STALE_DRAFT")
	}
	// The missing fields of a list element can make the values larger than the request.
	var values bytes.Buffer
	encoder := json.NewEncoder(&values)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(next); err != nil {
		return err
	}
	if values.Len()-1 > rule.limit {
		return e.problem(http.StatusRequestEntityTooLarge, "DRAFT_TOO_LARGE")
	}
	content, err := json.Marshal(section{Version: now.Version + 1, Values: values.Bytes()})
	if err != nil {
		return err
	}
	_, err = q.SaveOpeningDraft(ctx, dbsql.SaveOpeningDraftParams{ID: row.ID, Section: in.Section, Content: content})
	return err
}
