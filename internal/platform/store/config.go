package store

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/api"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// Schema 1 describes configuration only. It never grants access or entitlement.
// Variant overrides are limited to preparation time and reservation lifetime.
type timing struct {
	Preparation *int `json:"preparation_duration,omitempty"`
	TTL         *int `json:"ttl,omitempty"`
}
type Prepayment struct {
	Percent *int64 `json:"percent,omitempty"`
	Minor   *int64 `json:"minor,omitempty"`
}
type layer struct {
	Prepayment *Prepayment `json:"prepayment,omitempty"`
	Invite     *bool       `json:"staff_invite,omitempty"`
	timing
	Made        *bool   `json:"made_to_order,omitempty"`
	Stock       *bool   `json:"stock,omitempty"`
	Reservation *bool   `json:"reservation,omitempty"`
	Warehouse   *string `json:"warehouse_id,omitempty"`
	Unit        *string `json:"unit,omitempty"`
	Resource    *string `json:"resource_type,omitempty"`
}
type storefront struct {
	Color   string `json:"color"`
	Logo    string `json:"logo"`
	Open    bool   `json:"open"`
	Name    bool   `json:"require_name"`
	Phone   bool   `json:"require_phone"`
	Product string `json:"product_link"`
	// LogoMedia is an uploaded image. It takes precedence over the Logo address.
	LogoMedia   string `json:"logo_media,omitempty"`
	Description string `json:"description,omitempty"`
	// Layout is "grid" or "list". Empty means "grid".
	Layout string `json:"layout,omitempty"`
	// Comment shows an optional comment field in the order form.
	Comment bool `json:"comment,omitempty"`
}

// maxDescription is the longest store description in characters.
const maxDescription = 160

func (v storefront) valid() bool {
	return colorPattern.MatchString(v.Color) && len(v.Logo) <= 512 && (v.Logo == "" || logoPattern.MatchString(v.Logo)) &&
		(v.Product == "" || productPattern.MatchString(v.Product)) &&
		(v.LogoMedia == "" || uuidPattern.MatchString(v.LogoMedia)) &&
		utf8.RuneCountInString(v.Description) <= maxDescription && !strings.ContainsFunc(v.Description, unicode.IsControl) &&
		(v.Layout == "" || v.Layout == "grid" || v.Layout == "list")
}

// options returns the fields that schema 1 did not have at first.
func (v storefront) options() map[string]any {
	return map[string]any{"logo_media": v.LogoMedia, "description": v.Description, "layout": v.layout(), "comment": v.Comment}
}

func (v storefront) layout() string {
	if v.Layout == "" {
		return "grid"
	}
	return v.Layout
}

// logoURL returns an address that the browser can load, or an empty text.
func (v storefront) logoURL(ctx context.Context, media Objects, org, shop string) string {
	if v.LogoMedia == "" {
		return v.Logo
	}
	if media == nil {
		return ""
	}
	url, err := media.URL(ctx, org+"/"+shop+"/"+v.LogoMedia+".png")
	if err != nil {
		return ""
	}
	return url
}

var colorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
var logoPattern = regexp.MustCompile(`^https://[a-zA-Z0-9.-]+/[a-zA-Z0-9_./-]+$`)
var productPattern = regexp.MustCompile(`^https://t\.me/[a-zA-Z0-9_]+(/[a-zA-Z0-9_]+)?\?startapp=[a-zA-Z0-9_-]{1,512}$`)

type layers struct {
	Storefront *storefront `json:"storefront,omitempty"`
	Template   layer       `json:"template"`
	Store      layer       `json:"store"`
	Category   layer       `json:"category"`
	Product    layer       `json:"product"`
	Variant    timing      `json:"variant"`
}

func overlay[T any](dst **T, src *T) {
	if src != nil {
		*dst = src
	}
}

func invalidConfig(field string) error {
	return &api.Error{Status: 422, Code: "INVALID_CONFIG", Field: field}
}

func (l layers) resolve() (layer, error) {
	if l.Storefront != nil && !l.Storefront.valid() {
		return layer{}, invalidConfig("storefront")
	}
	if l.Category.Invite != nil || l.Product.Invite != nil {
		return layer{}, invalidConfig("staff_invite")
	}
	on := true
	off, ttl, resource := false, 900, "stock"
	out := layer{Invite: &on, Stock: &off, Reservation: &off, Made: &off, Resource: &resource, timing: timing{TTL: &ttl}}
	for _, v := range []layer{l.Template, l.Store, l.Category, l.Product, {timing: l.Variant}} {
		if p := v.Prepayment; p != nil {
			if (p.Percent == nil) == (p.Minor == nil) || p.Percent != nil && (*p.Percent < 0 || *p.Percent > 100) || p.Minor != nil && *p.Minor < 0 {
				return layer{}, invalidConfig("prepayment")
			}
			out.Prepayment = p
		}
		overlay(&out.Invite, v.Invite)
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
	var look storefront
	var org, shop string
	out, err := h.sellerTx(r, write, false, func(tx pgx.Tx, user string, s *login.Seller) (any, error) {
		ctx := r.Context()
		if chi.URLParam(r, "store_id") != s.StoreID {
			return nil, errNotFound
		}
		action := access.StoreRead
		if write {
			action = access.StoreSettingsUpdate
		}
		member, err := active(ctx, tx, user, s, action)
		if err != nil {
			return nil, err
		}
		version, data, entitled, err := snapshot(ctx, tx, s)
		if err != nil {
			return nil, err
		}
		var logo string
		if data.Storefront != nil {
			logo = data.Storefront.LogoMedia
		}
		var edit struct {
			Expected *int64  `json:"expected_version"`
			Schema   int     `json:"schema_version"`
			Layers   *layers `json:"layers"`
			Restore  *int64  `json:"restore_version"`
			Preview  bool    `json:"preview"`
		}
		conflict := &api.Error{Status: 409, Code: "STALE_CONFIG", Field: "expected_version"}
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
			// Only the owner of an upload can choose it. Others can keep the current logo.
			if v := data.Storefront; edit.Layers != nil && v != nil && v.LogoMedia != "" && v.LogoMedia != logo {
				err := AttachMedia(ctx, tx, s.OrganizationID, s.StoreID, user, []string{v.LogoMedia})
				if errors.Is(err, ErrMediaUnavailable) {
					return nil, invalidConfig("logo_media")
				}
				if err != nil {
					return nil, err
				}
			}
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
		// Schema 1 response layers are closed. Report policies separately so
		// existing readers can continue decoding the original layer shapes.
		policies := map[string]*Prepayment{}
		for key, v := range map[string]*layer{"template": &data.Template, "store": &data.Store, "category": &data.Category, "product": &data.Product, "effective": &effective} {
			if v.Prepayment != nil {
				policies[key] = v.Prepayment
				v.Prepayment = nil
			}
		}
		look, org, shop = storefront{}, s.OrganizationID, s.StoreID
		if data.Storefront != nil {
			look = *data.Storefront
			// The closed response layer keeps only its original fields.
			data.Storefront = &storefront{Color: look.Color, Logo: look.Logo, Open: look.Open, Name: look.Name, Phone: look.Phone, Product: look.Product}
		}
		return map[string]any{"prepayments": policies, "version": version, "schema_version": 1, "layers": data, "storefront_options": look.options(), "effective": effective, "capabilities": capabilities(member, entitled, effective)}, nil
	})
	if err != nil {
		fail(w, err)
		return
	}
	// Signing can contact the object store, so it runs after the transaction.
	out.(map[string]any)["logo_url"] = look.logoURL(r.Context(), h.Media, org, shop)
	api.JSON(w, http.StatusOK, out)
}

// Read the plan and latest revision in one statement under the active tenant.
func snapshot(ctx context.Context, tx pgx.Tx, s *login.Seller) (int64, layers, bool, error) {
	var version int64
	var data layers
	var entitled bool
	err := tx.QueryRow(ctx, `SELECT coalesce(v.version,0),coalesce(v.layers,'{}'::jsonb),s.staff_invite_entitled
 FROM tezroq.stores s LEFT JOIN LATERAL (
 SELECT version,layers FROM tezroq.settings_versions
 WHERE organization_id=s.organization_id AND store_id=s.id ORDER BY version DESC LIMIT 1
 ) v ON true WHERE s.organization_id=$1 AND s.id=$2`, s.OrganizationID, s.StoreID).Scan(&version, &data, &entitled)
	return version, data, entitled, err
}

func AdvancePolicy(ctx context.Context, tx pgx.Tx, org, shop string, version int64) (bps, minor int64, err error) {
	var data layers
	err = tx.QueryRow(ctx, `SELECT advance_minor,coalesce((SELECT layers FROM tezroq.settings_versions WHERE organization_id=$1 AND store_id=$2 AND version=$3),'{}'::jsonb) FROM tezroq.stores WHERE organization_id=$1 AND id=$2`, org, shop, version).Scan(&minor, &data)
	if err != nil {
		return
	}
	effective, err := data.resolve()
	if err != nil {
		return
	}
	if p := effective.Prepayment; p != nil {
		if p.Percent != nil {
			return *p.Percent * 100, 0, nil
		}
		minor = *p.Minor
	}
	return
}

const inviteAction = "staff.invite"

// Only implemented actions have entries. Unknown actions default to false.
func capabilities(m access.Member, entitled bool, effective layer) map[string]bool {
	return map[string]bool{inviteAction: entitled && effective.Invite != nil && *effective.Invite && m.Allows(access.StaffManage)}
}
