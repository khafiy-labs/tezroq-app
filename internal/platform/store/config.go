package store

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Schema 1 describes configuration only. It never grants access or entitlement.
// Variant overrides are limited to preparation time and reservation lifetime.
type timing struct {
	Preparation *int `json:"preparation_duration,omitempty"`
	TTL         *int `json:"ttl,omitempty"`
}
type layer struct {
	timing
	Made        *bool   `json:"made_to_order,omitempty"`
	Stock       *bool   `json:"stock,omitempty"`
	Reservation *bool   `json:"reservation,omitempty"`
	Warehouse   *string `json:"warehouse_id,omitempty"`
	Unit        *string `json:"unit,omitempty"`
	Resource    *string `json:"resource_type,omitempty"`
}
type layers struct {
	Template layer  `json:"template"`
	Store    layer  `json:"store"`
	Category layer  `json:"category"`
	Product  layer  `json:"product"`
	Variant  timing `json:"variant"`
}

func overlay[T any](dst **T, src *T) {
	if src != nil {
		*dst = src
	}
}

func invalidConfig(field string) error { return &apiError{422, "INVALID_CONFIG", field} }

func (l layers) resolve() (layer, error) {
	off, ttl, resource := false, 900, "stock"
	out := layer{Stock: &off, Reservation: &off, Made: &off, Resource: &resource, timing: timing{TTL: &ttl}}
	for _, v := range []layer{l.Template, l.Store, l.Category, l.Product, {timing: l.Variant}} {
		overlay(&out.Made, v.Made)
		overlay(&out.Stock, v.Stock)
		overlay(&out.Reservation, v.Reservation)
		overlay(&out.Preparation, v.Preparation)
		overlay(&out.TTL, v.TTL)
		overlay(&out.Resource, v.Resource)
		overlay(&out.Warehouse, v.Warehouse)
		overlay(&out.Unit, v.Unit)
	}
	// Explicit store prohibitions take precedence over descendants.
	for _, pair := range [][2]*bool{{l.Store.Stock, out.Stock}, {l.Store.Reservation, out.Reservation}, {l.Store.Made, out.Made}} {
		if pair[0] != nil && !*pair[0] && *pair[1] {
			return layer{}, invalidConfig("store")
		}
	}
	switch {
	case *out.Made && (out.Preparation == nil || *out.Preparation <= 0):
		return layer{}, invalidConfig("preparation_duration")
	case *out.Stock && (out.Warehouse == nil || !uuidPattern.MatchString(*out.Warehouse)):
		return layer{}, invalidConfig("warehouse_id")
	case *out.Stock && (out.Unit == nil || *out.Unit == ""):
		return layer{}, invalidConfig("unit")
	case *out.Reservation && (!*out.Stock || *out.Resource != "stock"):
		return layer{}, invalidConfig("resource_type")
	case *out.Reservation && *out.TTL <= 0:
		return layer{}, invalidConfig("ttl")
	}
	return out, nil
}

func (h Handler) config(w http.ResponseWriter, r *http.Request) {
	write := r.Method == http.MethodPatch
	h.seller(w, r, write, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		ctx := r.Context()
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, errNotFound
		}
		action := access.StoreRead
		if write {
			action = access.StoreSettingsUpdate
		}
		if _, err := active(ctx, tx, user, s, action); err != nil {
			return nil, err
		}
		var version int64
		var data layers
		err := tx.QueryRow(ctx, `SELECT version,layers FROM tezroq.settings_versions
 WHERE organization_id=$1 AND store_id=$2 ORDER BY version DESC LIMIT 1`, s.OrganizationID, s.StoreID).Scan(&version, &data)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, err
		}
		var edit struct {
			Expected *int64  `json:"expected_version"`
			Schema   int     `json:"schema_version"`
			Layers   *layers `json:"layers"`
			Restore  *int64  `json:"restore_version"`
			Preview  bool    `json:"preview"`
		}
		conflict := &apiError{409, "STALE_CONFIG", "expected_version"}
		if write {
			if err := decode(w, r, &edit); err != nil {
				return nil, err
			}
			if edit.Expected == nil {
				return nil, invalidConfig("expected_version")
			}
			if *edit.Expected != version {
				return nil, conflict
			}
			if edit.Schema != 1 {
				return nil, invalidConfig("schema_version")
			}
			if (edit.Layers == nil) == (edit.Restore == nil) {
				return nil, invalidConfig("layers")
			}
			if edit.Layers != nil {
				data = *edit.Layers
			} else {
				data = layers{}
				if *edit.Restore != 0 {
					err := tx.QueryRow(ctx, `SELECT layers FROM tezroq.settings_versions WHERE organization_id=$1 AND store_id=$2 AND version=$3`, s.OrganizationID, s.StoreID, *edit.Restore).Scan(&data)
					if errors.Is(err, pgx.ErrNoRows) {
						return nil, invalidConfig("restore_version")
					}
					if err != nil {
						return nil, err
					}
				}
			}
		}
		effective, err := data.resolve()
		if err != nil {
			return nil, err
		}
		if write && !edit.Preview {
			// Competing edits of the same revision contend on the primary key.
			version++
			tag, err := tx.Exec(ctx, `INSERT INTO tezroq.settings_versions
 (organization_id,store_id,version,schema_version,layers,actor_id)
 VALUES ($1,$2,$3,1,$4,$5) ON CONFLICT DO NOTHING`, s.OrganizationID, s.StoreID, version, data, user)
			if err != nil {
				return nil, err
			}
			if tag.RowsAffected() != 1 {
				return nil, conflict
			}
		}
		return map[string]any{"version": version, "schema_version": 1, "layers": data, "effective": effective}, nil
	})
}
