// Package industries supplies initial store settings and scenario fixtures.
// Module parameters describe requested behavior and grant no capabilities.
package industries

import (
	"errors"
	"time"
)

type Template struct {
	ID       string
	Version  int
	Settings InitialSettings
	Modules  map[string]map[string]any
	Demo     Demo
}

// InitialSettings is the schema-1 configuration PATCH body. Always send
// expected_version=0 so an existing store rejects reapplication.
type InitialSettings struct {
	ExpectedVersion int64                     `json:"expected_version"`
	SchemaVersion   int                       `json:"schema_version"`
	Layers          map[string]map[string]any `json:"layers"`
}

// Amounts are UZS minor units. Media fields describe inputs, never shared files.
type Demo struct {
	Product, SKU, Unit                    string
	Quantity, Available, Capacity, Booked int
	UnitMinor, DecorationMinor            int64
	Inscription                           string
	Quotes                                []Quote
}

type Quote struct {
	Version     int
	AmountMinor int64
	ValidUntil  time.Time
}

// New materializes a private copy for one new store. Supply the store's
// warehouse for stock and a scenario clock for dated fixtures.
func New(id string, version int, warehouse string, now time.Time) (Template, error) {
	if version != 1 {
		return Template{}, errors.New("unknown template version")
	}
	base := map[string]any{}
	modules := map[string]map[string]any{}
	t := Template{ID: id, Version: version, Settings: InitialSettings{SchemaVersion: 1, Layers: map[string]map[string]any{"template": base}}, Modules: modules}
	switch id {
	case "clothing":
		if warehouse == "" {
			return Template{}, errors.New("warehouse required")
		}
		base["stock"], base["warehouse_id"], base["unit"] = true, warehouse, "piece"
		base["reservation"], base["ttl"], base["resource_type"] = true, 900, "stock"
		modules["variants"] = map[string]any{"color": []string{"black"}, "size": []string{"M"}}
		t.Demo = Demo{Product: "Ko‘ylak", SKU: "BLACK-M", Unit: "piece", Quantity: 1, Available: 1, UnitMinor: 24900000}
	case "confectionery":
		base["made_to_order"], base["preparation_duration"] = true, 86400
		modules["scheduled"] = map[string]any{"timezone": "Asia/Tashkent", "slot": now.UTC().Add(48 * time.Hour), "capacity_unit": "kg"}
		modules["reservation"] = map[string]any{"resource_type": "slot", "ttl": 900}
		modules["customization"] = map[string]any{"field_schema_version": 1, "fields": map[string]string{"image": "file", "inscription": "text"}}
		modules["prepayment"] = map[string]any{"percent": 50}
		t.Demo = Demo{Product: "Tort", SKU: "CAKE", Unit: "kg", Quantity: 2, Capacity: 10, Booked: 8, UnitMinor: 18000000, DecorationMinor: 9000000, Inscription: "Tabriklaymiz!"}
	case "furniture":
		base["made_to_order"], base["preparation_duration"] = true, 604800
		expiry := now.UTC().Add(72 * time.Hour)
		modules["quotation"] = map[string]any{"version": 2, "valid_until": expiry}
		modules["customization"] = map[string]any{"field_schema_version": 1, "fields": map[string]string{"image": "file", "dimensions": "text"}}
		modules["prepayment"] = map[string]any{"percent": 30}
		t.Demo = Demo{Product: "Shkaf", SKU: "CUSTOM", Unit: "piece", Quantity: 1, Quotes: []Quote{{1, 400000000, expiry}, {2, 450000000, expiry}}}
	default:
		return Template{}, errors.New("unknown template")
	}
	if p := modules["prepayment"]; p != nil {
		base["prepayment"] = p
	}
	return t, nil
}

// IDs lists the published templates for initial store setup.
func IDs() []string { return []string{"clothing", "confectionery", "furniture"} }
