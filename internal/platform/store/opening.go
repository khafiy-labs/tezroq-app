package store

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

var errOpeningRequired = &api.Error{Status: 403, Code: "STORE_OPENING_REQUIRED"}

// The gate never grants permission. Every setup endpoint retains its scope,
// role, plan, validation and CSRF checks.
func openingOperation(path, method, shop string) bool {
	// Platform routes have their own platform authorization, independent of the selected seller store.
	if strings.HasPrefix(path, "/api/v1/platform/") {
		return true
	}
	switch path {
	case "/api/v1/stores", "/api/v1/session/store", "/api/v1/store",
		"/api/v1/setup/draft", "/api/v1/invitations/accept", "/api/v1/organizations":
		return true
	}
	prefix := "/api/v1/stores/" + shop + "/"
	if !strings.HasPrefix(path, prefix) {
		return false
	}
	rest := strings.TrimPrefix(path, prefix)
	kind, _, _ := strings.Cut(rest, "/")
	switch kind {
	case "setup", "onboarding", "products", "categories", "variants", "attributes",
		"images", "prices", "media", "bot", "sales-policy", "sales-state", "payment-methods":
		return true
	case "inventory":
		return rest == "inventory" && method == http.MethodGet ||
			rest == "inventory/warehouses" && method == http.MethodGet ||
			rest == "inventory/movements" && method == http.MethodPost
	case "settings":
		return method == http.MethodGet || method == http.MethodPatch
	case "effective-config":
		return method == http.MethodGet
	}
	return false
}

func requireOpened(ctx context.Context, tx pgx.Tx, s login.Seller, m access.Member) error {
	if m.Role != "owner" || m.Support {
		return nil
	}
	setup, err := dbsql.New(tx).GetStoreSetup(ctx, dbsql.GetStoreSetupParams{
		OrganizationID: s.OrganizationID, StoreID: s.StoreID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // Legacy shop.
	}
	if err != nil {
		return err
	}
	if setup.LaunchedAt == nil {
		return errOpeningRequired
	}
	return nil
}

func checkOpening(r *http.Request, tx pgx.Tx, user string, s login.Seller) error {
	if user == "" || s.StoreID == "" || openingOperation(r.URL.Path, r.Method, s.StoreID) {
		return nil
	}
	// Existing endpoints must retain their 404 for a different store.
	if target := chi.URLParam(r, "store_id"); target != "" && target != s.StoreID {
		return nil
	}
	ctx := r.Context()
	if err := Scope(ctx, tx, user, s.OrganizationID, s.StoreID); err != nil {
		if errors.Is(err, ErrNotMember) {
			return nil
		}
		return err
	}
	m, err := access.Load(ctx, tx, s.OrganizationID, s.StoreID, user)
	if errors.Is(err, access.ErrNotMember) {
		return nil
	}
	if err != nil {
		return err
	}
	return requireOpened(ctx, tx, s, m)
}
