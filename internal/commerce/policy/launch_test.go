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
		"new store": {func(l *launch) { *l = launch{sales: sales(store.Draft, Direct, true), chat: true}; l.Guided = true }, []string{"product", "bot"}, []string{"product", "sales_policy", "bot"}, accepts{}},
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
		"no chat":         {func(l *launch) { l.chat = false }, []string{"chat"}, nil, accepts{Orders: true}},
		"no answer":       {func(l *launch) { l.AnswerSent = false }, nil, nil, accepts{Inquiries: true, Orders: true}},
		"payment off":     {func(l *launch) { l.active, l.methods = broken, off }, nil, []string{"sales_policy"}, accepts{Inquiries: true}},
		"no product":      {func(l *launch) { l.hasProduct = false }, []string{"product"}, []string{"product"}, accepts{Inquiries: true}},
		"paused":          {func(l *launch) { l.sales.State = store.Paused }, nil, nil, accepts{}},
		"inquiries":       {func(l *launch) { l.sales = sales(store.InquiriesOnly, Direct, false) }, nil, nil, accepts{Inquiries: true}},
		"orders alone":    {func(l *launch) { l.sales.Consultation = false }, nil, nil, accepts{Orders: true}},
		"quote":           {func(l *launch) { l.sales, l.active, l.OrderTested = sales(store.Live, Quote, true), quoted, false }, nil, nil, accepts{Inquiries: true, Offers: true}},
		"quote, no chat":  {func(l *launch) { l.sales, l.active, l.chat = sales(store.Live, Quote, true), quoted, false }, []string{"chat"}, []string{"chat"}, accepts{}},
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
	// The reason tells the panel what the seller does next.
	for name, c := range map[string]struct {
		change func(*launch)
		want   Questions
	}{
		"open":            {func(*launch) {}, Questions{"open", ""}},
		"draft":           {func(l *launch) { l.sales.State = store.Draft }, Questions{"closed", ""}},
		"paused, no chat": {func(l *launch) { l.sales.State, l.chat = store.Paused, false }, Questions{"closed", ""}},
		"orders alone":    {func(l *launch) { l.sales.Consultation = false }, Questions{"closed", ""}},
		"no chat":         {func(l *launch) { l.chat = false }, Questions{"unavailable", "CHAT_DISABLED"}},
		"no bot": {func(l *launch) {
			l.GetLaunchFactsRow = facts(func(f *dbsql.GetLaunchFactsRow) { f.HasBot, f.BotConnected = false, false })
		}, Questions{"unavailable", "BOT_NOT_CONNECTED"}},
		"new bot":     {func(l *launch) { l.BotConnected = false }, Questions{"unavailable", "BOT_CONNECTING"}},
		"slow bot":    {func(l *launch) { l.BotConnected, l.BotError = false, "BOT_UNAVAILABLE" }, Questions{"unavailable", "BOT_UNAVAILABLE"}},
		"suspended":   {func(l *launch) { l.Suspended = true }, Questions{"closed", "STORE_SUSPENDED"}},
		"revoked bot": {func(l *launch) { l.BotError = "BOT_TOKEN_REVOKED" }, Questions{"unavailable", "BOT_TOKEN_REVOKED"}},
		// A failure of the photo or the menu does not stop the messages.
		"photo error": {func(l *launch) { l.BotError = "BOT_REJECTED" }, Questions{"open", ""}},
	} {
		l := base
		c.change(&l)
		if got := l.questions(); got != c.want || got.Open() != l.accepts().Inquiries {
			t.Errorf("%s: questions %+v, want %+v", name, got, c.want)
		}
	}
	// Terms that only deliver cannot sell when delivery has no rates.
	courier := Policy{Version: 1, Terms: Terms{Path: Direct, Delivery: true, Payments: []Rule{{Method: "cash", Timing: Receipt, Fulfillments: []string{Delivery}}}}}
	if courier.sells(works, false) || !courier.sells(works, true) {
		t.Error("delivery without rates")
	}
}

func TestOpeningNeedsPaymentsForEachWay(t *testing.T) {
	cash := Rule{Method: "cash", Timing: Receipt, Fulfillments: []string{Pickup}}
	terms := Terms{Path: Quote, Consultation: true, Pickup: true, Delivery: true, Payments: []Rule{cash}}
	p := Policy{Version: 1, Terms: terms}
	l := launch{active: p, latest: p, methods: []payment.Method{{Name: "cash", OnReceipt: true}}, delivers: true}
	if got := l.lacksTerms(); len(got) != 1 || got[0] != "PAYMENT_REQUIRED" {
		t.Fatalf("partial terms passed: %v", got)
	}
	p.Terms.Payments[0].Fulfillments = []string{Pickup, Delivery}
	l.active, l.latest = p, p
	if got := l.lacksTerms(); len(got) != 0 {
		t.Fatal(got)
	}
	l.methods[0].Issue = "METHOD_OFF"
	if got := l.lacksTerms(); len(got) != 1 || got[0] != "PAYMENT_REQUIRED" {
		t.Fatalf("unavailable method passed: %v", got)
	}
}

func TestGuidedOpeningRealFacts(t *testing.T) {
	l := launch{GetLaunchFactsRow: dbsql.GetLaunchFactsRow{Guided: true, Opening: true, AnyProduct: true, HasBot: true, BotConnected: true}, sales: store.Sales{GetSalesStateRow: dbsql.GetSalesStateRow{State: store.Draft, Path: Direct}}, hasProduct: true, chat: false, domains: true,
		active: Policy{Version: 1, Terms: Terms{Path: Direct, Pickup: true, Payments: []Rule{{Method: "cash", Timing: Receipt, Fulfillments: []string{Pickup}}}}}, methods: []payment.Method{{Name: "cash", OnReceipt: true}}}
	l.latest = l.active
	if got := missing(l.steps(), store.Live); !slices.Equal(got, []string{"store_setup", "product"}) {
		t.Fatal(got)
	}
	l.SetupReady = true
	l.AddressSet = true
	l.inStock = true
	if got := missing(l.steps(), store.Live); len(got) != 0 {
		t.Fatal(got)
	}
	l.AddressSet = false
	l.domains = false
	if got := missing(l.steps(), store.Live); len(got) != 0 {
		t.Fatal(got)
	}
	l.sales.Path = Quote
	if got := missing(l.steps(), store.Live); !slices.Equal(got, []string{"chat"}) {
		t.Fatal(got)
	}
	l.chat = true
	if got := missing(l.steps(), store.Live); len(got) != 0 {
		t.Fatal(got)
	}
}
