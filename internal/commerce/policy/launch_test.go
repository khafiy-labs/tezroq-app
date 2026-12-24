package policy

import (
	"slices"
	"testing"

	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

func TestLaunch(t *testing.T) {
	cash := Policy{Version: 1, Terms: Terms{Path: Direct, Pickup: true, Payments: []Rule{{Method: "cash", Timing: Receipt, Fulfillments: []string{Pickup}}}}}
	broken := cash
	broken.Issues = []Issue{{"METHOD_OFF", "terms.payments[0].method"}}
	quoted := Policy{Version: 1, Terms: Terms{Path: Quote, Consultation: true}}
	sales := func(state, path string, consultation bool) store.Sales {
		return store.Sales{GetSalesStateRow: dbsql.GetSalesStateRow{State: state, Path: path, Consultation: consultation}}
	}
	done := dbsql.GetLaunchFactsRow{Guided: true, AnyProduct: true, HasBot: true, BotConnected: true, OrderTested: true, QuestionReceived: true, AnswerSent: true}
	facts := func(change func(*dbsql.GetLaunchFactsRow)) dbsql.GetLaunchFactsRow {
		f := done
		change(&f)
		return f
	}
	works := []payment.Method{{Name: "cash", OnReceipt: true}}
	off := []payment.Method{{Name: "cash", OnReceipt: true, Issue: "METHOD_OFF"}}
	base := launch{GetLaunchFactsRow: done, sales: sales(store.Live, Direct, true), active: cash, latest: cash, hasProduct: true, methods: works, chat: true}
	for name, c := range map[string]struct {
		change          func(*launch)
		inquiries, live []string
		want            accepts
	}{
		"ready":     {func(*launch) {}, nil, nil, accepts{Inquiries: true, Orders: true}},
		"new store": {func(l *launch) { *l = launch{sales: sales(store.Draft, Direct, true), chat: true}; l.Guided = true }, []string{"product", "bot", "question_test"}, []string{"product", "sales_policy", "bot", "order_test"}, accepts{}},
		// A store that is older than the setup keeps its shared bot and needs no tests.
		"old store": {func(l *launch) {
			*l = launch{sales: sales(store.Live, Direct, true), hasProduct: true, methods: works, chat: true, shared: true}
		}, nil, nil, accepts{Inquiries: true, Orders: true}},
		"shared bot": {func(l *launch) {
			l.GetLaunchFactsRow = facts(func(f *dbsql.GetLaunchFactsRow) { f.HasBot, f.BotConnected = false, false })
			l.shared = true
		}, []string{"bot"}, []string{"bot"}, accepts{Orders: true}},
		"revoked bot":     {func(l *launch) { l.BotError = "BOT_TOKEN_REVOKED" }, []string{"bot"}, []string{"bot"}, accepts{Orders: true}},
		"waiting webhook": {func(l *launch) { l.BotConnected = false }, []string{"bot"}, []string{"bot"}, accepts{Orders: true}},
		"no chat":         {func(l *launch) { l.chat = false }, []string{"question_test"}, nil, accepts{Orders: true}},
		"no answer":       {func(l *launch) { l.AnswerSent = false }, []string{"question_test"}, nil, accepts{Inquiries: true, Orders: true}},
		"payment off":     {func(l *launch) { l.active, l.methods = broken, off }, nil, []string{"sales_policy"}, accepts{Inquiries: true}},
		"no product":      {func(l *launch) { l.hasProduct = false }, []string{"product"}, []string{"product"}, accepts{Inquiries: true}},
		"paused":          {func(l *launch) { l.sales.State = store.Paused }, nil, nil, accepts{}},
		"inquiries":       {func(l *launch) { l.sales = sales(store.InquiriesOnly, Direct, false) }, nil, nil, accepts{Inquiries: true}},
		"orders alone":    {func(l *launch) { l.sales.Consultation = false }, nil, nil, accepts{Orders: true}},
		"quote":           {func(l *launch) { l.sales, l.active, l.OrderTested = sales(store.Live, Quote, true), quoted, false }, nil, nil, accepts{Inquiries: true, Offers: true}},
		"quote, no chat":  {func(l *launch) { l.sales, l.active, l.chat = sales(store.Live, Quote, true), quoted, false }, []string{"question_test"}, []string{"question_test"}, accepts{}},
	} {
		l := base
		c.change(&l)
		steps := l.steps()
		if got := missing(steps, store.InquiriesOnly); !slices.Equal(got, c.inquiries) {
			t.Errorf("%s: inquiries need %v, want %v", name, got, c.inquiries)
		}
		if got := missing(steps, store.Live); !slices.Equal(got, c.live) {
			t.Errorf("%s: live needs %v, want %v", name, got, c.live)
		}
		if got := l.accepts(); got != c.want {
			t.Errorf("%s: accepts %+v, want %+v", name, got, c.want)
		}
	}
	// Terms that only deliver cannot sell when delivery has no rates.
	courier := Policy{Version: 1, Terms: Terms{Path: Direct, Delivery: true, Payments: []Rule{{Method: "cash", Timing: Receipt, Fulfillments: []string{Delivery}}}}}
	if courier.sells(works, false) || !courier.sells(works, true) {
		t.Error("delivery without rates")
	}
}
