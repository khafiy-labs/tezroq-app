package organization

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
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
	err := tx.QueryRow(ctx, `INSERT INTO tezroq.store_creations(user_id,organization_id,store_id,request_digest)
 VALUES ($1,gen_random_uuid(),gen_random_uuid(),$2) ON CONFLICT (user_id) DO NOTHING
 RETURNING organization_id::text,store_id::text`, user, request).Scan(&ids.Organization, &ids.Store)
	if errors.Is(err, pgx.ErrNoRows) {
		// A retry works only while the account can still open the store.
		err = tx.QueryRow(ctx, `SELECT c.organization_id::text,c.store_id::text FROM tezroq.store_creations c
 JOIN tezroq.memberships m USING (organization_id,store_id,user_id)
 WHERE c.user_id=$1 AND c.request_digest=$2 AND m.blocked_at IS NULL`, user, request).Scan(&ids.Organization, &ids.Store)
		if errors.Is(err, pgx.ErrNoRows) {
			err = errLimit
		}
		return false, err
	}
	if err != nil {
		return false, err
	}
	// An employee works in the store of the employer. A blocked owner still owns the store.
	var member bool
	err = tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM tezroq.memberships
 WHERE user_id=$1 AND (blocked_at IS NULL OR role='owner'))`, user).Scan(&member)
	if err == nil && member {
		err = errLimit
	}
	return err == nil, err
}

func provision(ctx context.Context, tx pgx.Tx, user, name string, ids result) error {
	var branch string
	err := tx.QueryRow(ctx, "SELECT gen_random_uuid()::text").Scan(&branch)
	if err != nil {
		return err
	}
	if err = tenant.Scope(ctx, tx, ids.Organization, ids.Store); err != nil {
		return err
	}
	if err = tenant.Audit(ctx, tx, user, middleware.GetReqID(ctx)); err != nil {
		return err
	}
	batch := new(pgx.Batch)
	batch.Queue("INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)", ids.Organization, name)
	batch.Queue("INSERT INTO tezroq.stores(organization_id,id,name) VALUES ($1,$2,$3)", ids.Organization, ids.Store, name)
	batch.Queue("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Asosiy filial')", ids.Organization, ids.Store, branch)
	batch.Queue(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name,is_default)
 VALUES ($1,$2,$3,'Asosiy ombor',true)`, ids.Organization, ids.Store, branch)
	batch.Queue(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role)
 VALUES ($1,$2,$3,'owner')`, ids.Organization, ids.Store, user)
	return tx.SendBatch(ctx, batch).Close()
}
