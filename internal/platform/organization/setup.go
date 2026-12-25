package organization

import (
	"slices"

	"github.com/khafiy-labs/tezroq-app/database/dbsql"
)

// Answers are what the owner selected about a new store. An empty value or nil
// means no answer yet. The panel can recommend a value for it, but only an
// answer counts.
type Answers struct {
	Industry    string `json:"industry,omitempty"`
	Preparation string `json:"preparation,omitempty"`
	// Variants and Date are optional properties of the products.
	Variants *bool  `json:"variants,omitempty"`
	Date     *bool  `json:"date,omitempty"`
	Purchase string `json:"purchase,omitempty"`
}

// Purchase paths of the third screen.
const (
	Self  = "self"
	Quote = "quote"
	Both  = "both"
)

var choices = map[string][]string{
	"industry":    {"clothing", "confectionery", "cosmetics", "flowers", "furniture", "other"},
	"preparation": {"ready", "made", "both"},
	"purchase":    {Self, Quote, Both},
}

func (a Answers) values() map[string]string {
	return map[string]string{"industry": a.Industry, "preparation": a.Preparation, "purchase": a.Purchase}
}

func (a Answers) fields(wrong func(name, value string) bool) []string {
	out := []string{}
	for name, value := range a.values() {
		if wrong(name, value) {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

// Invalid names the answers with an unknown value.
func (a Answers) Invalid() []string {
	return a.fields(func(name, value string) bool { return value != "" && !slices.Contains(choices[name], value) })
}

// Missing names the required questions without an answer.
func (a Answers) Missing() []string {
	return a.fields(func(_, value string) bool { return value == "" })
}

// BuyerPresentation derives only the allowlisted, non-private presentation
// fields from setup choices. Ready-stock defaults live with the business
// setup configuration; core checkout does not branch on industry.
var readyAskDate = map[string]bool{"clothing": false, "cosmetics": false}

func (a Answers) BuyerPresentation() (string, *bool) {
	if !slices.Contains(choices["industry"], a.Industry) {
		return "", a.Date
	}
	if a.Date != nil || a.Preparation != "ready" {
		return a.Industry, a.Date
	}
	if value, ok := readyAskDate[a.Industry]; ok {
		return a.Industry, &value
	}
	return a.Industry, nil
}

// closed is the first settings version of a new store. The owner opens the
// store with the switch in the store design.
const closed = `{"template":{},"store":{},"category":{},"product":{},"variant":{},"storefront":{"color":"#b83a14","logo":"","open":false,"require_name":true,"require_phone":true,"product_link":""}}`

func closedSettings(ids result, user string) dbsql.AddSettingsVersionParams {
	return dbsql.AddSettingsVersionParams{OrganizationID: ids.Organization, StoreID: ids.Store, Version: 1, Layers: []byte(closed), ActorID: user}
}
