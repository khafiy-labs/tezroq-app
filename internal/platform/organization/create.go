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
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/tenant"
)

type result struct {
	Organization string `json:"organization_id"`
	Store        string `json:"store_id"`
}

// errLimit means the account already has a store or has opened one before.
var errLimit = errors.New("store limit")

// Create opens the first store of an account. A repeated request with the same
// Idempotency-Key and name gets the store of the first one.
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
			Name string `json:"name"`
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		dec.DisallowUnknownFields()
		if dec.Decode(&input) != nil || dec.Decode(new(any)) != io.EOF || strings.TrimSpace(input.Name) == "" || strings.ContainsRune(input.Name, 0) {
			fail(400, "INVALID_NAME")
			return
		}
		name := strings.TrimSpace(input.Name)
		var request []byte
		if key := r.Header.Get("Idempotency-Key"); len(key) > 128 {
			fail(400, "INVALID_IDEMPOTENCY_KEY")
			return
		} else if key != "" {
			// JSON keeps the border between the key and the name.
			raw, _ := json.Marshal([]string{key, name})
			sum := sha256.Sum256(raw)
			request = sum[:]
		}
		ctx := r.Context()
		var ids result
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
			created, err := claim(ctx, tx, user, request, &ids)
			if err != nil {
				return err
			}
			if created {
				ok, err := login.ReserveOrganization(ctx, tx, cookie.Value)
				if err != nil {
					return err
				}
				if !ok {
					return quota
				}
				if err := provision(ctx, tx, user, name, ids); err != nil {
					return err
				}
			}
			// The new store becomes the active one for this session.
			return login.SelectStore(ctx, tx, cookie.Value, ids.Organization, ids.Store)
		})
		if errors.Is(err, errLimit) {
			fail(409, "STORE_LIMIT")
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
		api.JSON(w, 201, ids)
	}
}

// claim takes the only store of the account and reports whether the caller must
// create it. A parallel claim of the same account waits for the first one.
func claim(ctx context.Context, tx pgx.Tx, user string, request []byte, ids *result) (bool, error) {
	if err := tenant.User(ctx, tx, user); err != nil {
		return false, err
	}
	q := dbsql.New(tx)
	claimed, err := q.ClaimStoreCreation(ctx, dbsql.ClaimStoreCreationParams{UserID: user, RequestDigest: request})
	if errors.Is(err, pgx.ErrNoRows) {
		prior, err := q.FindStoreCreation(ctx, dbsql.FindStoreCreationParams{UserID: user, RequestDigest: request})
		if errors.Is(err, pgx.ErrNoRows) {
			err = errLimit
		}
		*ids = result{prior.OrganizationID, prior.StoreID}
		return false, err
	}
	if err != nil {
		return false, err
	}
	*ids = result{claimed.OrganizationID, claimed.StoreID}
	member, err := q.UserHasStore(ctx, user)
	if err == nil && member {
		err = errLimit
	}
	return err == nil, err
}

func provision(ctx context.Context, tx pgx.Tx, user, name string, ids result) error {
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
	if err = q.CreateStore(ctx, dbsql.CreateStoreParams{OrganizationID: org, ID: store, Name: name}); err != nil {
		return err
	}
	if err = q.CreateDefaultBranch(ctx, dbsql.CreateDefaultBranchParams{OrganizationID: org, StoreID: store, ID: branch}); err != nil {
		return err
	}
	if err = q.CreateDefaultWarehouse(ctx, dbsql.CreateDefaultWarehouseParams{OrganizationID: org, StoreID: store, BranchID: branch}); err != nil {
		return err
	}
	return q.CreateMembership(ctx, dbsql.CreateMembershipParams{OrganizationID: org, StoreID: store, UserID: user, Role: "owner"})
}
