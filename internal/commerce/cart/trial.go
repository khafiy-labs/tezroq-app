package cart

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/database/dbsql"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/platform/bot"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

// testCheckout runs the real checkout of a tester and rolls it back. So the
// order, the stock, the money, the events and the reports never see the test.
func (s Service) testCheckout(ctx context.Context, t pgx.Tx, session login.Buyer, key string, shop store.Shop, b buyerOrder) (any, error) {
	org, shopID := s.Scope.OrganizationID, s.Scope.StoreID
	if strings.TrimSpace(key) == "" || len(key) > 128 {
		return nil, buyerInvalid("Idempotency-Key")
	}
	tester, err := bot.IsTester(ctx, t, org, shopID, session.Telegram)
	if err != nil {
		return nil, err
	}
	if !tester {
		return nil, buyerError{status: 409, code: "TEST_ENDED"}
	}
	// The key of a test must not match the key of a real order.
	digest := sha256.Sum256([]byte(key))
	key, b.trial = "test:"+hex.EncodeToString(digest[:]), true
	inner, err := t.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer inner.Rollback(ctx)
	out, err := s.buyerCheckout(ctx, inner, session, key, true, shop, b)
	if err != nil {
		return nil, err
	}
	made, _ := out.(created)
	id, _ := made["order_id"].(string)
	buyer, err := customer.FindBuyer(ctx, inner, org, shopID, session.Telegram)
	if err != nil {
		return nil, err
	}
	order, err := dbsql.New(inner).GetBuyerOrder(ctx, dbsql.GetBuyerOrderParams{OrganizationID: org, StoreID: shopID, ActorID: buyer.UserID, ID: id})
	if err != nil {
		return nil, err
	}
	if err = inner.Rollback(ctx); err != nil {
		return nil, err
	}
	total, err := strconv.ParseInt(order.TotalMinor, 10, 64)
	if err != nil {
		return nil, err
	}
	err = bot.SaveTestOrder(ctx, t, org, shopID, bot.TestOrder{Telegram: session.Telegram, Key: key, Currency: order.Currency, Total: total, Delivery: order.Delivery})
	return result{"test": true, "total_minor": order.TotalMinor, "currency": order.Currency, "delivery": order.Delivery}, err
}
