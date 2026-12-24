package inventory

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// Expired standalone reservations stop occupying a slot before the sweep.
// In contrast a linked order's active hold remains occupied until the
// transactional expiry worker releases it: partial payments, pending proof,
// and uncertain provider operations can protect it beyond the deadline.
const slotOccupies = `r.status<>'released' AND (r.status<>'active' OR r.expires_at>clock_timestamp()
 OR EXISTS(SELECT 1 FROM tezroq.orders o WHERE (o.organization_id,o.store_id,o.reservation_id)=(r.organization_id,r.store_id,r.id)))`

// QuoteSlot is a calendar slot the seller may offer. Reading it never holds capacity.
type QuoteSlot struct {
	ID        string    `json:"id"`
	StartsAt  time.Time `json:"starts_at"`
	Available int64     `json:"available"`
}

// QuoteSlots returns existing future slots (including full slots for context).
// configured indicates whether this shop uses a calendar at all, even if all dates passed.
func QuoteSlots(ctx context.Context, tx pgx.Tx, org, shop string) (slots []QuoteSlot, configured bool, err error) {
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM tezroq.calendar_slots WHERE organization_id=$1 AND store_id=$2)`, org, shop).Scan(&configured)
	if err != nil {
		return nil, false, err
	}
	rows, err := tx.Query(ctx, `SELECT s.id::text,s.starts_at,greatest(s.capacity-coalesce((SELECT sum(r.slot_units) FROM tezroq.reservations r WHERE r.organization_id=s.organization_id AND r.store_id=s.store_id AND r.slot_id=s.id AND `+slotOccupies+`),0),0)::bigint FROM tezroq.calendar_slots s WHERE s.organization_id=$1 AND s.store_id=$2 AND s.starts_at>clock_timestamp() ORDER BY s.starts_at,s.id LIMIT 100`, org, shop)
	if err != nil {
		return nil, false, err
	}
	slots, err = pgx.CollectRows(rows, pgx.RowToStructByPos[QuoteSlot])
	return slots, configured, err
}

// CheckQuoteSlot verifies the negotiated slot and date against current capacity,
// but does not put a hold on it. ReserveWithTTL/HoldScheduledQuote lock it again.
func CheckQuoteSlot(ctx context.Context, tx pgx.Tx, org, shop string, slot SlotRequest) (time.Time, error) {
	var id pgtype.UUID
	if id.Scan(slot.ID) != nil || !id.Valid || slot.Units <= 0 {
		return time.Time{}, ErrInvalid
	}
	var starts time.Time
	var fits bool
	err := tx.QueryRow(ctx, `SELECT s.starts_at,coalesce((SELECT sum(r.slot_units) FROM tezroq.reservations r WHERE r.organization_id=s.organization_id AND r.store_id=s.store_id AND r.slot_id=s.id AND `+slotOccupies+`),0)+$4::bigint<=s.capacity FROM tezroq.calendar_slots s WHERE s.organization_id=$1 AND s.store_id=$2 AND s.id=$3 AND s.starts_at>clock_timestamp()`, org, shop, id.String(), slot.Units).Scan(&starts, &fits)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && !fits {
		return time.Time{}, ErrCapacity
	}
	return starts, err
}

// HoldScheduledQuote creates a capacity-only reservation for individual work.
// The caller authorizes the buyer and uses an immutable quote-version hash.
// The slot row write serializes capacity checks even for SNAPSHOT transactions.
func HoldScheduledQuote(ctx context.Context, tx pgx.Tx, actor, org, shop string, hash []byte, ttl time.Duration, slot SlotRequest) (string, error) {
	var key pgtype.UUID
	if key.Scan(slot.ID) != nil || !key.Valid || slot.Units <= 0 || len(hash) != 32 || ttl <= 0 {
		return "", ErrInvalid
	}
	slot.ID = key.String()
	var id string
	err := pgx.BeginFunc(ctx, tx, func(t pgx.Tx) error {
		tag, err := t.Exec(ctx, `UPDATE tezroq.calendar_slots SET revision=revision+1 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND starts_at>clock_timestamp()`, org, shop, slot.ID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return ErrCapacity
		}
		// A repeated request must not extend expiry or count capacity again.
		var active bool
		err = t.QueryRow(ctx, `SELECT id::text,status='active' AND expires_at>clock_timestamp() AND slot_id=$5 AND slot_units=$6 FROM tezroq.reservations WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND batch_hash=$4`, org, shop, actor, hash, slot.ID, slot.Units).Scan(&id, &active)
		if err == nil {
			if !active {
				return ErrConflict
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if _, err = CheckQuoteSlot(ctx, t, org, shop, slot); err != nil {
			return err
		}
		return t.QueryRow(ctx, `INSERT INTO tezroq.reservations(organization_id,store_id,actor_id,batch_hash,expires_at,slot_id,slot_units) VALUES($1,$2,$3,$4,clock_timestamp()+$5::bigint*interval '1 microsecond',$6,$7) RETURNING id::text`, org, shop, actor, hash, ttl.Microseconds(), slot.ID, slot.Units).Scan(&id)
	})
	return id, err
}
