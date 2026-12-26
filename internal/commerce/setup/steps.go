package setup

import (
	"context"
	"slices"
	"strings"

	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/policy"
)

// Steps of the opening flow, in order.
const (
	stepStore    = "store"
	stepProduct  = "product"
	stepSales    = "sales"
	stepTelegram = "telegram"
)

// step is one part of the opening flow. The server finds its state in the data
// of the store, never in a number from the client.
type step struct {
	Key string `json:"key"`
	// Ready means that the owner can go on.
	Ready bool `json:"ready"`
	// Issues has the codes of what is missing.
	Issues []string `json:"issues"`
	// Product is the product that the product step continues with.
	Product string `json:"product_id,omitempty"`
}

// view is the draft with its steps.
func (e editor) view(ctx context.Context) (any, error) {
	d, err := e.load(ctx)
	if err != nil {
		return nil, err
	}
	facts, err := dbsql.New(e.tx).GetOpeningFacts(ctx, dbsql.GetOpeningFactsParams{OrganizationID: e.org, StoreID: e.shop})
	if err != nil {
		return nil, err
	}
	sale, err := policy.Ready(ctx, e.tx, e.org, e.shop)
	if err != nil {
		return nil, err
	}
	d.Steps = steps(d, e.addresses && !facts.AddressSet, facts.ProductID, sale)
	if d.Launched == nil {
		d.Step = current(d.Steps)
	}
	return d, nil
}

func steps(d draft, lacksAddress bool, product string, sale policy.Readiness) []step {
	about := []string{}
	for _, name := range d.Answers.Missing() {
		about = append(about, strings.ToUpper(name)+"_REQUIRED")
	}
	if len(about) == 0 && d.Completed == nil {
		about = append(about, "FINISH_REQUIRED")
	}
	telegram := sale.Bot
	if lacksAddress {
		telegram = append(slices.Clone(telegram), "ADDRESS_REQUIRED")
	}
	out := []step{}
	for _, s := range []step{
		{Key: stepStore, Issues: about},
		{Key: stepProduct, Issues: sale.Product, Product: product},
		{Key: stepSales, Issues: sale.Terms},
		{Key: stepTelegram, Issues: telegram},
	} {
		s.Ready = len(s.Issues) == 0
		out = append(out, s)
	}
	return out
}

// current is the first step that is not ready. The last step also has the
// launch, so a store with four ready steps stays there.
func current(steps []step) *string {
	for _, s := range steps {
		if !s.Ready {
			return &s.Key
		}
	}
	return &steps[len(steps)-1].Key
}
