package organization

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/catalog/starter"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

type result struct {
	Organization string `json:"organization_id"`
	Store        string `json:"store_id"`
}

// Create opens a closed store with an unfinished setup for an account. An
// account at its limit gets the store that it already owns. A repeated request
// with the same Idempotency-Key, name and industry gets the store of the first
// one. The key of the opening draft always gives its one store, also with
// another name.
func Create(pool *pgxpool.Pool, origin string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		fail := func(status int, code string) { (&api.Error{Status: status, Code: code}).WriteError(w) }
		if origin == "" || r.Header.Get("Origin") != origin {
			fail(403, "INVALID_ORIGIN")
			return
		}
		cookie, err := r.Cookie("__Host-session")
		if err != nil || cookie.Value == "" {
			fail(401, "UNAUTHORIZED")
			return
		}
		var input struct {
			Name     string `json:"name"`
			Industry string `json:"industry"`
			Locale   string `json:"locale"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		dec.DisallowUnknownFields()
		if dec.Decode(&input) != nil || dec.Decode(new(any)) != io.EOF || strings.TrimSpace(input.Name) == "" || strings.ContainsRune(input.Name, 0) {
			fail(400, "INVALID_NAME")
			return
		}
		name, answers := strings.TrimSpace(input.Name), Answers{Industry: input.Industry}
		if len(answers.Invalid()) > 0 {
			fail(422, "INVALID_INDUSTRY")
			return
		}
		if !starter.KnownLocale(input.Locale) {
			fail(422, "INVALID_LOCALE")
			return
		}
		key := r.Header.Get("Idempotency-Key")
		var request creation
		if len(key) > 128 {
			fail(400, "INVALID_IDEMPOTENCY_KEY")
			return
		} else if key != "" {
			// JSON keeps the border between the parts. The locale is not a part, so
			// a retry in another language gets the same store.
			parts := []string{key, name}
			if answers != (Answers{}) {
				parts = append(parts, input.Industry)
			}
			request = creation{key: key, whole: digest(parts...), draft: digest("draft", key)}
		}
		ctx := r.Context()
		var ids result
		var state outcome
		quota := errors.New("session quota")
		unauthorized := false
		err = transaction.WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
			seller, err := login.LockSeller(ctx, tx, cookie.Value, true)
			if err != nil {
				unauthorized = errors.Is(err, pgx.ErrNoRows)
				return err
			}
			user, err := login.EnsureUser(ctx, tx, seller)
			if err != nil {
				return err
			}
			ids, state, err = claim(ctx, tx, user, request)
			if err != nil {
				return err
			}
			if state == opened {
				ok, err := login.ReserveOrganization(ctx, tx, cookie.Value)
				if err != nil {
					return err
				}
				if !ok {
					return quota
				}
				if err := provision(ctx, tx, user, name, input.Locale, ids, answers); err != nil {
					return err
				}
				shop := starter.Shop{Organization: ids.Organization, ID: ids.Store, User: user}
				if err := starter.Apply(ctx, tx, shop, answers.Industry, input.Locale); err != nil {
					return err
				}
			}
			// The store becomes the active one for this session.
			return login.SelectStore(ctx, tx, cookie.Value, ids.Organization, ids.Store)
		})
		if errors.Is(err, ErrLimit) {
			ErrLimit.WriteError(w)
			return
		}
		if errors.Is(err, quota) {
			fail(429, "SESSION_QUOTA")
			return
		}
		if unauthorized {
			fail(401, "UNAUTHORIZED")
			return
		}
		if err != nil {
			fail(500, "CREATE_FAILED")
			return
		}
		status := 201
		if state == existing {
			status = 200
		}
		api.JSON(w, status, ids)
	}
}

type outcome int

const (
	opened   outcome = iota // The caller must create the store.
	repeated                // The store of an earlier request with the same key.
	existing                // The account is at its limit and already owns the store.
)

// creation identifies a request with an Idempotency-Key.
type creation struct {
	key string
	// whole covers the key and the body. draft covers only the key, and it
	// stands for the key that the server gave with the opening draft.
	whole, draft []byte
}

func digest(parts ...string) []byte {
	raw, _ := json.Marshal(parts)
	sum := sha256.Sum256(raw)
	return sum[:]
}

// claim decides which store the request gets.
func claim(ctx context.Context, tx pgx.Tx, user string, request creation) (result, outcome, error) {
	q := dbsql.New(tx)
	if err := lockOwner(ctx, tx, user); err != nil {
		return result{}, 0, err
	}
	used := request.whole
	if request.key != "" {
		prior, err := q.FindStoreCreation(ctx, dbsql.FindStoreCreationParams{UserID: user, RequestDigests: [][]byte{request.whole, request.draft}})
		if !errors.Is(err, pgx.ErrNoRows) {
			return result{prior.OrganizationID, prior.StoreID}, repeated, err
		}
		if err := tenant.Actor(ctx, tx, user); err != nil {
			return result{}, 0, err
		}
		known, err := q.IsDraftKey(ctx, dbsql.IsDraftKeyParams{UserID: user, Key: request.key})
		if err != nil {
			return result{}, 0, err
		}
		if known {
			used = request.draft
		}
	}
	org, err := q.NewID(ctx)
	if err != nil {
		return result{}, 0, err
	}
	store, err := q.NewID(ctx)
	if err != nil {
		return result{}, 0, err
	}
	limit := CheckLimit(ctx, tx, user, store)
	if limit != nil && !errors.Is(limit, ErrLimit) {
		return result{}, 0, limit
	}
	if err := tenant.User(ctx, tx, user); err != nil {
		return result{}, 0, err
	}
	if limit != nil {
		owned, err := q.FindOwnedStore(ctx, user)
		if errors.Is(err, pgx.ErrNoRows) {
			err = ErrLimit
		}
		return result{owned.OrganizationID, owned.StoreID}, existing, err
	}
	err = q.ClaimStoreCreation(ctx, dbsql.ClaimStoreCreationParams{UserID: user, OrganizationID: org, StoreID: store, RequestDigest: used})
	return result{org, store}, opened, err
}

func provision(ctx context.Context, tx pgx.Tx, user, name, locale string, ids result, answers Answers) error {
	q := dbsql.New(tx)
	branch, err := q.NewID(ctx)
	if err != nil {
		return err
	}
	if err = tenant.Scope(ctx, tx, ids.Organization, ids.Store); err != nil {
		return err
	}
	if err = tenant.Audit(ctx, tx, user, middleware.GetReqID(ctx)); err != nil {
		return err
	}
	org, store := ids.Organization, ids.Store
	if err = q.CreateOrganization(ctx, dbsql.CreateOrganizationParams{ID: org, Name: name}); err != nil {
		return err
	}
	if err = q.CreateStore(ctx, dbsql.CreateStoreParams{OrganizationID: org, ID: store, Name: name, Locale: locale}); err != nil {
		return err
	}
	if err = q.CreateDefaultBranch(ctx, dbsql.CreateDefaultBranchParams{OrganizationID: org, StoreID: store, ID: branch}); err != nil {
		return err
	}
	if err = q.CreateDefaultWarehouse(ctx, dbsql.CreateDefaultWarehouseParams{OrganizationID: org, StoreID: store, BranchID: branch}); err != nil {
		return err
	}
	raw, err := json.Marshal(answers)
	if err != nil {
		return err
	}
	if err = q.AddStoreSetup(ctx, dbsql.AddStoreSetupParams{OrganizationID: org, StoreID: store, Answers: raw}); err != nil {
		return err
	}
	if err = q.NewStoreOnboarding(ctx, dbsql.NewStoreOnboardingParams{OrganizationID: org, StoreID: store}); err != nil {
		return err
	}
	if _, err = q.AddSettingsVersion(ctx, closedSettings(ids, user)); err != nil {
		return err
	}
	if err = q.CreateMembership(ctx, dbsql.CreateMembershipParams{OrganizationID: org, StoreID: store, UserID: user, Role: "owner"}); err != nil {
		return err
	}
	return q.MoveOpeningDraft(ctx, dbsql.MoveOpeningDraftParams{UserID: user, OrganizationID: org, StoreID: store, Name: name, Industry: answers.Industry})
}
