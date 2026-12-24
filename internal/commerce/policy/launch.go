package policy

import (
	"slices"

	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Status values of a step. Only stepReady means that it works now.
const (
	stepTodo        = "todo"
	stepProgress    = "progress"
	stepReady       = "ready"
	stepError       = "error"
	stepUnavailable = "unavailable"
)

// step is one condition of the opening.
type step struct {
	Key    string  `json:"key"`
	Status string  `json:"status"`
	Issues []Issue `json:"issues"`
	// For lists the states that need this step.
	For []string `json:"required_for"`
}

// launch is everything that decides whether the store can open.
type launch struct {
	dbsql.GetLaunchFactsRow
	sales          store.Sales
	active, latest Policy
	hasProduct     bool
	methods        []payment.Method
	delivers       bool
	// chat is the service for messages, and shared is the bot of the platform.
	chat, shared bool
}

func (l launch) bot() (status, issue string) {
	switch {
	case !l.HasBot && l.shared && !l.Guided:
		return stepReady, ""
	case !l.HasBot:
		return stepTodo, ""
	case l.BotError == "BOT_TOKEN_REVOKED" || l.BotError == "BOT_WEBHOOK_FOREIGN":
		return stepError, l.BotError
	case !l.BotConnected:
		return stepProgress, l.BotError
	}
	return stepReady, ""
}

func (l launch) question() string {
	switch {
	case !l.chat:
		return stepUnavailable
	case l.QuestionReceived && l.AnswerSent:
		return stepReady
	case l.QuestionReceived:
		return stepProgress
	}
	return stepTodo
}

// steps lists the conditions in the order of the work. A store that is older
// than the setup works without the tests and can use the shared bot.
func (l launch) steps() []step {
	out := []step{}
	add := func(key, status string, issues []Issue, targets ...string) {
		out = append(out, step{key, status, append([]Issue{}, issues...), append([]string{}, targets...)})
	}
	pick := func(ready, begun bool) string {
		switch {
		case ready:
			return stepReady
		case begun:
			return stepProgress
		}
		return stepTodo
	}
	quote := l.sales.Quote()
	add("product", pick(l.hasProduct, l.AnyProduct), nil, store.InquiriesOnly, store.Live)

	switch {
	case l.active.Version == 0:
		add("sales_policy", pick(!l.Guided, l.latest.Version > 0), l.latest.Issues, store.Live)
	case len(l.active.Issues) > 0:
		add("sales_policy", stepError, l.active.Issues, store.Live)
	default:
		add("sales_policy", stepReady, nil, store.Live)
	}

	status, code := l.bot()
	var issues []Issue
	if code != "" {
		issues = []Issue{{code, "bot"}}
	}
	needs := []string{store.InquiriesOnly}
	if l.Guided || l.HasBot || quote {
		needs = append(needs, store.Live)
	}
	add("bot", status, issues, needs...)

	needs = nil
	if status = l.question(); l.Guided || status == stepUnavailable {
		needs = append(needs, store.InquiriesOnly)
		if quote {
			needs = append(needs, store.Live)
		}
	}
	add("question_test", status, nil, needs...)

	needs = nil
	if l.Guided && !quote {
		needs = append(needs, store.Live)
	}
	add("order_test", pick(l.OrderTested, false), nil, needs...)
	return out
}

// unchecked names the conditions of an opening that no feature can check yet,
// so the panel never shows them as ready. No page saves the seller, the offer
// and the terms for the buyers. They do not refuse an opening: the owner
// checks them, and docs/payments.md names the planned work.
var unchecked = []string{"seller_terms"}

// missing names the steps that the state still needs.
func missing(steps []step, state string) []string {
	out := []string{}
	for _, s := range steps {
		if s.Status != stepReady && slices.Contains(s.For, state) {
			out = append(out, s.Key)
		}
	}
	return out
}

// sells reports whether a buyer has at least one way to receive an order with
// a payment method that works now.
func (p Policy) sells(methods []payment.Method, delivers bool) bool {
	for _, m := range methods {
		if m.Issue != "" {
			continue
		}
		if p.Version == 0 {
			return true
		}
		for _, r := range p.Terms.Payments {
			if r.Method == m.Name && slices.ContainsFunc(r.Fulfillments, func(way string) bool { return p.Offers(way) && (way == Pickup || delivers) }) {
				return true
			}
		}
	}
	return false
}

// accepts is what works now, apart from the state that the owner selected.
type accepts struct {
	Inquiries bool `json:"inquiries"`
	Offers    bool `json:"offers"`
	Orders    bool `json:"orders"`
}

func (l launch) accepts() accepts {
	bot, _ := l.bot()
	talks := l.chat && bot == stepReady
	return accepts{
		Inquiries: l.sales.Inquiries() && talks,
		Offers:    l.sales.Offers() && talks,
		Orders:    l.sales.Orders() && !l.sales.Quote() && l.hasProduct && l.active.sells(l.methods, l.delivers),
	}
}
