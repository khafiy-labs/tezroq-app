// Package customer records purchasers in an already authorized tenant transaction.
package customer

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
)

type Profile struct {
	Name, Phone string
	Tags        []string
	Consents    map[string]bool
}

// ErrPhone means that a phone has a wrong format or no real digits.
var ErrPhone = errors.New("invalid customer phone")

var (
	international = regexp.MustCompile(`^\+[1-9][0-9]{7,14}$`)
	uzbek         = regexp.MustCompile(`^\+998[1-9][0-9]{8}$`)
	// A country code of one to three digits before zeros only.
	zeros = regexp.MustCompile(`^\+[1-9][0-9]{0,2}0+$`)
)
var separators = strings.NewReplacer(" ", "", "\u00a0", "", "-", "", "(", "", ")", "", "\t", "")

// NormalizePhone checks a typed phone and returns the format that the database
// stores. packages/ui/phone.ts repeats these rules. Do not check a stored
// phone with it: an old order can have a phone that these rules refuse.
func NormalizePhone(raw string) (string, error) {
	n := separators.Replace(strings.TrimSpace(raw))
	switch {
	case strings.HasPrefix(n, "00"):
		n = "+" + n[2:]
	case len(n) == 9 && !strings.HasPrefix(n, "+"):
		n = "+998" + n
	case len(n) == 12 && strings.HasPrefix(n, "998"):
		n = "+" + n
	}
	if !international.MatchString(n) || zeros.MatchString(n) || strings.HasPrefix(n, "+998") && !uzbek.MatchString(n) {
		return "", ErrPhone
	}
	return n, nil
}

// Record creates a distinct profile unless the caller supplies an authorized
// purchaser ID. Existing profile details never change through checkout.
func Record(ctx context.Context, tx pgx.Tx, org, store, order, id, source, contact, address string, p *Profile) error {
	if id == "" {
		var err error
		id, err = Create(ctx, tx, org, source, contact, address, p)
		if err != nil {
			return err
		}
	}
	_, err := tx.Exec(ctx, `INSERT INTO tezroq.customer_orders(organization_id,store_id,order_id,customer_id) VALUES($1,$2,$3,$4)`, org, store, order, id)
	return err
}

// Consent appends a decision. The newest row for a purpose is current.
func Consent(ctx context.Context, tx pgx.Tx, org, id, purpose string, granted bool) error {
	_, err := tx.Exec(ctx, `INSERT INTO tezroq.consents(organization_id,customer_id,purpose,granted) VALUES($1,$2,$3,$4)`, org, id, purpose, granted)
	return err
}

// Create always allocates a fresh identity, including for shared phones.
func Create(ctx context.Context, tx pgx.Tx, org, source, contact, address string, p *Profile) (string, error) {
	var id string
	if p == nil {
		p = &Profile{}
	}
	name := strings.TrimSpace(p.Name)
	if name == "" {
		name = contact
	}
	phone := p.Phone
	if phone == "" {
		phone, _ = NormalizePhone(contact)
	} else {
		var err error
		phone, err = NormalizePhone(phone)
		if err != nil {
			return "", err
		}
	}
	if err := tx.QueryRow(ctx, `INSERT INTO tezroq.customers(organization_id,display_name,source,tags) VALUES($1,$2,$3,coalesce($4::text[],'{}')) RETURNING id`, org, name, source, p.Tags).Scan(&id); err != nil {
		return "", err
	}
	kind := "contact"
	if normalized, err := NormalizePhone(contact); err == nil && normalized == phone {
		kind, contact, phone = "phone", normalized, ""
	}
	if _, err := tx.Exec(ctx, `INSERT INTO tezroq.customer_channels VALUES($1,$2,$3,$4)`, org, id, kind, contact); err != nil {
		return "", err
	}
	if phone != "" {
		if _, err := tx.Exec(ctx, `INSERT INTO tezroq.customer_channels VALUES($1,$2,'phone',$3)`, org, id, phone); err != nil {
			return "", err
		}
	}
	if strings.TrimSpace(address) != "" {
		if _, err := tx.Exec(ctx, `INSERT INTO tezroq.addresses(organization_id,customer_id,address) VALUES($1,$2,$3)`, org, id, address); err != nil {
			return "", err
		}
	}
	for purpose, granted := range p.Consents {
		if err := Consent(ctx, tx, org, id, purpose, granted); err != nil {
			return "", err
		}
	}
	return id, nil
}
