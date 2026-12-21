package organization

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"io"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

type result struct {
	Organization string `json:"organization_id"`
	Store        string `json:"store_id"`
}

func Create(pool *pgxpool.Pool, origin string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fail := func(status int, code string) {
			w.WriteHeader(status)
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code}})
		}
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
		ctx := r.Context()
		var ids result
		quota := errors.New("session quota")
		unauthorized := false
		err = transaction.WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
			email, err := login.SellerEmail(ctx, tx, cookie.Value)
			if err != nil {
				unauthorized = errors.Is(err, pgx.ErrNoRows)
				return err
			}
			ok, err := login.ReserveOrganization(ctx, tx, cookie.Value)
			if err != nil {
				return err
			}
			if !ok {
				return quota
			}
			if err := provision(ctx, tx, email, strings.TrimSpace(input.Name), &ids); err != nil {
				return err
			}
			// The new store becomes the active one for this session.
			return login.SelectStore(ctx, tx, cookie.Value, ids.Organization, ids.Store)
		})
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
		w.WriteHeader(201)
		json.NewEncoder(w).Encode(ids)
	}
}

func provision(ctx context.Context, tx pgx.Tx, email, name string, ids *result) error {
	var branch string
	err := tx.QueryRow(ctx, `SELECT set_config('app.organization_id',gen_random_uuid()::text,true),
 set_config('app.store_id',gen_random_uuid()::text,true), gen_random_uuid()::text`).Scan(&ids.Organization, &ids.Store, &branch)
	if err != nil {
		return err
	}
	batch := new(pgx.Batch)
	batch.Queue("INSERT INTO tezroq.users(email) VALUES ($1) ON CONFLICT (email) DO NOTHING", email)
	batch.Queue(`SELECT set_config('app.actor_id',id::text,true), set_config('app.request_id',$2,true) FROM tezroq.users WHERE email=$1`, email, middleware.GetReqID(ctx))
	batch.Queue("INSERT INTO tezroq.organizations(id,name) VALUES ($1,$2)", ids.Organization, name)
	batch.Queue("INSERT INTO tezroq.stores(organization_id,id,name) VALUES ($1,$2,$3)", ids.Organization, ids.Store, name)
	batch.Queue("INSERT INTO tezroq.branches(organization_id,store_id,id,name) VALUES ($1,$2,$3,'Asosiy filial')", ids.Organization, ids.Store, branch)
	batch.Queue(`INSERT INTO tezroq.warehouses(organization_id,store_id,branch_id,name,is_default)
 VALUES ($1,$2,$3,'Asosiy ombor',true)`, ids.Organization, ids.Store, branch)
	batch.Queue(`INSERT INTO tezroq.memberships(organization_id,store_id,user_id,role)
 VALUES ($1,$2,(SELECT id FROM tezroq.users WHERE email=$3),'owner')`, ids.Organization, ids.Store, email)
	return tx.SendBatch(ctx, batch).Close()
}
