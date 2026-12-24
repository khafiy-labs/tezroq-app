package cart

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/customer"
	"github.com/khafiy-labs/tezroq-app/internal/platform/login"
)

// contactBot is the bot that can receive the phone of this buyer, or zero.
func contactBot(session login.Buyer, shared int64) int64 {
	if session.Bot != 0 {
		return session.Bot
	}
	return shared
}

// buyerProfile fills the checkout form. Values that the buyer saved come before
// the name in Telegram, which is only a suggestion.
func (s Service) buyerProfile(ctx context.Context, t pgx.Tx, session login.Buyer, shared int64) (any, error) {
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	var saved customer.Saved
	buyer, err := customer.FindBuyer(ctx, t, org, shop, session.Telegram)
	if err == nil {
		saved, err = customer.Load(ctx, t, org, buyer.CustomerID)
	}
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	phone, err := customer.SharedContact(ctx, t, org, shop, session.Telegram)
	if err != nil {
		return nil, err
	}
	if saved.Name == "" {
		saved.Name = session.Name
	}
	if saved.Addresses == nil {
		saved.Addresses = []customer.Address{}
	}
	if saved.Recipients == nil {
		saved.Recipients = []customer.Recipient{}
	}
	return result{"saved": saved.Held, "name": saved.Name, "phone": saved.Phone, "phone_verified": saved.Verified, "username": session.Username,
		"telegram_phone": phone, "can_request_contact": contactBot(session, shared) != 0, "addresses": saved.Addresses, "recipients": saved.Recipients}, nil
}

func (s Service) forgetProfile(ctx context.Context, t pgx.Tx, session login.Buyer) (any, error) {
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	// A checkout at the same time would save the data again.
	if err := lockBuyer(ctx, t, org, session.Telegram); err != nil {
		return nil, err
	}
	if err := customer.DropContact(ctx, t, org, shop, session.Telegram); err != nil {
		return nil, err
	}
	buyer, err := customer.FindBuyer(ctx, t, org, shop, session.Telegram)
	if err == nil {
		err = customer.Forget(ctx, t, org, buyer.CustomerID)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		err = nil
	}
	return result{"saved": false}, err
}

func (s Service) askContact(ctx context.Context, t pgx.Tx, session login.Buyer, shared int64) (any, error) {
	bot := contactBot(session, shared)
	if bot == 0 {
		return nil, buyerError{status: 409, code: "CONTACT_UNAVAILABLE"}
	}
	err := customer.AskContact(ctx, t, s.Scope.OrganizationID, s.Scope.StoreID, session.Telegram, bot)
	return result{"requested": true}, err
}

// keep saves the checkout for the next order when the buyer asked for it, and
// drops the phone that Telegram shared for this order.
func (s Service) keep(ctx context.Context, t pgx.Tx, session login.Buyer, id string, b buyerOrder) error {
	org, shop := s.Scope.OrganizationID, s.Scope.StoreID
	if b.Save {
		shared, err := customer.SharedContact(ctx, t, org, shop, session.Telegram)
		if err != nil {
			return err
		}
		d := customer.Details{Name: b.Name, Phone: b.Phone, Verified: shared != "" && shared == b.Phone}
		if b.Delivery != nil {
			d.Address = customer.Address{Address: b.Delivery.Address, Zone: b.Delivery.Zone, Location: b.point}
		}
		if p := b.Recipient; p != nil {
			d.Recipient = &customer.Recipient{Name: p.Name, Phone: p.Phone}
		}
		if err = customer.Save(ctx, t, org, id, d); err != nil {
			return err
		}
	}
	return customer.DropContact(ctx, t, org, shop, session.Telegram)
}
