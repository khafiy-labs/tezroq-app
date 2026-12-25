package policy

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// Values of Questions.Status.
const (
	// QuestionsOpen means that a new question comes in now.
	QuestionsOpen = "open"
	// QuestionsClosed means that the store takes no new questions by the
	// decision of its owner or of the platform.
	QuestionsClosed = "closed"
	// QuestionsDown means that the owner takes questions, but the service that
	// brings them does not work.
	QuestionsDown = "unavailable"
)

// Issues, together with the errors of the bot.
const (
	issueSuspended  = "STORE_SUSPENDED"
	issueChatOff    = "CHAT_DISABLED"
	issueNoBot      = "BOT_NOT_CONNECTED"
	issueConnecting = "BOT_CONNECTING"
)

// Questions is the one fact that decides whether a store takes a new question
// now. The panel, the Mini App and the bots use it. An open conversation and a
// question about an order do not need it.
type Questions struct {
	Status string `json:"status"`
	// Issue is the reason of QuestionsDown, or issueSuspended.
	Issue string `json:"issue"`
}

// Open reports whether a new question comes in now.
func (q Questions) Open() bool { return q.Status == QuestionsOpen }

func (l launch) questions() Questions {
	status, issue := l.bot()
	switch {
	case l.Suspended:
		return Questions{QuestionsClosed, issueSuspended}
	case !l.sales.Inquiries():
		return Questions{Status: QuestionsClosed}
	case !l.chat:
		return Questions{QuestionsDown, issueChatOff}
	case status == stepReady:
		return Questions{Status: QuestionsOpen}
	case issue != "":
		return Questions{QuestionsDown, issue}
	case status == stepTodo:
		return Questions{QuestionsDown, issueNoBot}
	}
	return Questions{QuestionsDown, issueConnecting}
}

// LoadQuestions reads the fact under the active tenant context. chat tells
// whether the service for messages is on, and shared whether the bot of the
// platform takes messages.
func LoadQuestions(ctx context.Context, tx pgx.Tx, org, shop string, sales store.Sales, chat, shared bool) (Questions, error) {
	l := launch{sales: sales, chat: chat, shared: shared}
	f, err := dbsql.New(tx).GetQuestionFacts(ctx, dbsql.GetQuestionFactsParams{OrganizationID: org, StoreID: shop})
	if err != nil {
		return Questions{Status: QuestionsClosed}, err
	}
	l.Suspended, l.Guided, l.HasBot, l.BotConnected, l.BotError = f.Suspended, f.Guided, f.HasBot, f.BotConnected, f.BotError
	return l.questions(), nil
}
