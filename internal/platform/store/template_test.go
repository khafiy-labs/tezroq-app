package store

import (
	"bytes"
	"encoding/json"
	"testing"
	"time"

	"github.com/khafiy-labs/tezroq-app/internal/industries"
)

func TestInitialSettings(t *testing.T) {
	for _, id := range industries.IDs() {
		t.Run(id, func(t *testing.T) {
			fixture, err := industries.New(id, 1, "022d1751-4de2-40ff-88d5-11be2e736561", time.Unix(1000, 0))
			if err != nil {
				t.Fatal(err)
			}
			body, err := json.Marshal(fixture.Settings)
			if err != nil {
				t.Fatal(err)
			}
			var edit struct {
				Expected *int64 `json:"expected_version"`
				Schema   int    `json:"schema_version"`
				Layers   layers `json:"layers"`
			}
			decoder := json.NewDecoder(bytes.NewReader(body))
			decoder.DisallowUnknownFields()
			if err := decoder.Decode(&edit); err != nil {
				t.Fatal(err)
			}
			if edit.Expected == nil || *edit.Expected != 0 || edit.Schema != 1 {
				t.Fatal("unsafe initial revision")
			}
			effective, err := edit.Layers.resolve()
			if err != nil {
				t.Fatal(err)
			}
			if !*effective.Stock && !*effective.Made {
				t.Fatal("missing initial configuration")
			}
		})
	}
}
