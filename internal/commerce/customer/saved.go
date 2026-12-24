package customer

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/location"
)

// maxSaved limits the addresses and the recipients of one buyer. The oldest go first.
const maxSaved = 5

// savedPurpose is the consent to keep the checkout data. It gives no right to
// send marketing.
const savedPurpose = "checkout_profile"

// held requires explicit checkout-profile consent; legacy order contact data
// is not permission to reuse the details in checkout. The query GetCustomer
// repeats this rule.
const held = `coalesce((SELECT granted FROM tezroq.consents WHERE organization_id=c.organization_id AND customer_id=c.id AND purpose='` + savedPurpose + `' ORDER BY recorded_at DESC LIMIT 1),
 false)`

type Address struct {
	Address string `json:"address"`
	Zone    string `json:"zone"`
	// Location is the point that the buyer confirmed for this address, or nil.
	Location *location.Point `json:"location"`
}

// Recipient is another person who receives an order of the buyer.
type Recipient struct {
	Name  string `json:"name"`
	Phone string `json:"phone"`
	Address
}

// Saved is what a buyer kept for the next order in one store.
type Saved struct {
	Held        bool
	Name, Phone string
	// Verified means that Telegram confirmed the phone.
	Verified   bool
	Addresses  []Address
	Recipients []Recipient
}

// Load reads the saved data of a buyer, the last used first.
func Load(ctx context.Context, tx pgx.Tx, org, id string) (Saved, error) {
	var s Saved
	err := tx.QueryRow(ctx, `SELECT `+held+`,display_name,coalesce(p.value,''),p.verified_at IS NOT NULL FROM tezroq.customers c
 LEFT JOIN LATERAL (SELECT value,verified_at FROM tezroq.customer_channels WHERE organization_id=c.organization_id AND customer_id=c.id AND kind='phone' LIMIT 1) p ON true
 WHERE c.organization_id=$1 AND c.id=$2`, org, id).Scan(&s.Held, &s.Name, &s.Phone, &s.Verified)
	if err != nil || !s.Held {
		return Saved{}, err
	}
	// A profile without a name shows its phone.
	if s.Name == s.Phone || s.Name == unnamed {
		s.Name = ""
	}
	rows, err := tx.Query(ctx, "SELECT address,zone,location FROM tezroq.addresses WHERE organization_id=$1 AND customer_id=$2 ORDER BY used_at DESC,id", org, id)
	if err != nil {
		return s, err
	}
	if s.Addresses, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Address]); err != nil {
		return s, err
	}
	rows, err = tx.Query(ctx, "SELECT name,phone,address,zone,location FROM tezroq.recipients WHERE organization_id=$1 AND customer_id=$2 ORDER BY used_at DESC,id", org, id)
	if err != nil {
		return s, err
	}
	s.Recipients, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (r Recipient, err error) {
		return r, row.Scan(&r.Name, &r.Phone, &r.Address.Address, &r.Zone, &r.Location)
	})
	return s, err
}

// Details are the values of one checkout. The phones are normalized. With a
// recipient the address belongs to that person and not to the buyer.
type Details struct {
	Name, Phone string
	// Verified means that Telegram confirmed this phone for the account.
	Verified bool
	Address
	Recipient *Recipient
}

// Save keeps the details for the next order. Call it only when the buyer asked
// for it. Empty details change nothing, and an edited address is a new one.
func Save(ctx context.Context, tx pgx.Tx, org, id string, d Details) error {
	exec := func(sql string, args ...any) (int64, error) {
		tag, err := tx.Exec(ctx, sql, append([]any{org, id}, args...)...)
		return tag.RowsAffected(), err
	}
	if d.Name != "" {
		if _, err := exec("UPDATE tezroq.customers SET display_name=$3 WHERE organization_id=$1 AND id=$2", d.Name); err != nil {
			return err
		}
	}
	if d.Phone != "" {
		if _, err := exec("DELETE FROM tezroq.customer_channels WHERE organization_id=$1 AND customer_id=$2 AND NOT (kind='phone' AND value=$3)", d.Phone); err != nil {
			return err
		}
		if _, err := exec(`INSERT INTO tezroq.customer_channels(organization_id,customer_id,kind,value,verified_at) VALUES($1,$2,'phone',$3,CASE WHEN $4 THEN now() END)
 ON CONFLICT(organization_id,customer_id,kind,value) DO UPDATE SET verified_at=excluded.verified_at WHERE excluded.verified_at IS NOT NULL`, d.Phone, d.Verified); err != nil {
			return err
		}
	}
	if r := d.Recipient; r != nil {
		// An order for pickup keeps the address of the last delivery.
		if _, err := exec(`INSERT INTO tezroq.recipients AS r(organization_id,customer_id,name,phone,address,zone,location,used_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,clock_timestamp())
 ON CONFLICT(organization_id,customer_id,name,phone) DO UPDATE SET used_at=excluded.used_at,
 address=CASE WHEN excluded.address='' THEN r.address ELSE excluded.address END,
 zone=CASE WHEN excluded.address='' THEN r.zone ELSE excluded.zone END,
 location=CASE WHEN excluded.address='' OR excluded.location IS NULL AND (r.address,r.zone)=(excluded.address,excluded.zone) THEN r.location ELSE excluded.location END`, r.Name, r.Phone, d.Address.Address, d.Zone, d.Location); err != nil {
			return err
		}
		if _, err := exec(`DELETE FROM tezroq.recipients WHERE organization_id=$1 AND customer_id=$2 AND id NOT IN
 (SELECT id FROM tezroq.recipients WHERE organization_id=$1 AND customer_id=$2 ORDER BY used_at DESC,id LIMIT $3)`, maxSaved); err != nil {
			return err
		}
	} else if d.Address.Address != "" {
		n, err := exec("UPDATE tezroq.addresses SET used_at=clock_timestamp(),location=coalesce($5::jsonb,location) WHERE organization_id=$1 AND customer_id=$2 AND address=$3 AND zone=$4", d.Address.Address, d.Zone, d.Location)
		if err != nil {
			return err
		}
		if n == 0 {
			if _, err = exec("INSERT INTO tezroq.addresses(organization_id,customer_id,address,zone,location,used_at) VALUES($1,$2,$3,$4,$5::jsonb,clock_timestamp())", d.Address.Address, d.Zone, d.Location); err != nil {
				return err
			}
		}
		if _, err = exec(`DELETE FROM tezroq.addresses WHERE organization_id=$1 AND customer_id=$2 AND id NOT IN
 (SELECT id FROM tezroq.addresses WHERE organization_id=$1 AND customer_id=$2 ORDER BY used_at DESC,id LIMIT $3)`, maxSaved); err != nil {
			return err
		}
	}
	return decide(ctx, tx, org, id, true)
}

// Forget deletes the saved data. The orders keep their own contact and address.
func Forget(ctx context.Context, tx pgx.Tx, org, id string) error {
	for _, sql := range []string{
		"DELETE FROM tezroq.customer_channels WHERE organization_id=$1 AND customer_id=$2",
		"DELETE FROM tezroq.addresses WHERE organization_id=$1 AND customer_id=$2",
		"DELETE FROM tezroq.recipients WHERE organization_id=$1 AND customer_id=$2",
		"UPDATE tezroq.customers SET display_name='" + unnamed + "' WHERE organization_id=$1 AND id=$2",
	} {
		if _, err := tx.Exec(ctx, sql, org, id); err != nil {
			return err
		}
	}
	return decide(ctx, tx, org, id, false)
}

func decide(ctx context.Context, tx pgx.Tx, org, id string, saved bool) error {
	if err := Consent(ctx, tx, org, id, savedPurpose, saved); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "SELECT tezroq.record_profile_change($1,$2)", id, saved)
	return err
}
