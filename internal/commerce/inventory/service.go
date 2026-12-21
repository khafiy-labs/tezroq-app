package inventory

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/khafiy-labs/tezroq-app/internal/platform/access"
	"github.com/khafiy-labs/tezroq-app/internal/platform/store"
)

var (
	ErrDenied   = errors.New("inventory permission required")
	ErrStock    = errors.New("insufficient stock or reserved quantity")
	ErrConflict = errors.New("inventory key reused with different request")
	ErrPending  = errors.New("inventory request in progress")
	ErrInvalid  = errors.New("invalid inventory movement")
	decimal     = regexp.MustCompile(`^(0|[1-9][0-9]{0,13})(\.[0-9]{1,6})?$`)
)

type Movement struct {
	Kind, Warehouse, Destination, Variant string
	// Quantity is an absolute physical total for count and a positive amount otherwise.
	Quantity string
}

// Apply uses a savepoint so a failed transfer never leaves a partial movement.
func Apply(ctx context.Context, tx pgx.Tx, actor, org, shop, key string, m Movement) error {
	return apply(ctx, tx, actor, org, shop, key, m, access.InventoryAdjust)
}

func apply(ctx context.Context, tx pgx.Tx, actor, org, shop, key string, m Movement, permission access.Action) error {
	if !decimal.MatchString(m.Quantity) || (m.Kind != "count" && strings.Trim(m.Quantity, "0.") == "") ||
		strings.TrimSpace(key) == "" || len(key) > 128 || (m.Kind == "transfer") != (m.Destination != "") {
		return ErrInvalid
	}
	return pgx.BeginFunc(ctx, tx, func(t pgx.Tx) error {
		if err := store.Scope(ctx, t, actor, org, shop); err != nil {
			return err
		}
		member, err := access.Load(ctx, t, org, shop, actor)
		if err != nil {
			return err
		}
		sites := []string{m.Warehouse}
		if m.Kind == "transfer" {
			sites = append(sites, m.Destination)
		}
		for i, w := range sites {
			var branch string
			if err = t.QueryRow(ctx, `SELECT id,branch_id FROM tezroq.warehouses WHERE organization_id=$1 AND store_id=$2 AND id=$3`, org, shop, w).Scan(&sites[i], &branch); err != nil {
				return err
			}
			if !member.Can(permission, access.Target{BranchID: branch}) {
				return ErrDenied
			}
		}
		if len(sites) == 2 && sites[0] == sites[1] {
			return ErrInvalid
		}
		body, _ := json.Marshal(m)
		hash := sha256.Sum256(body)
		if _, fraction, _ := strings.Cut(m.Quantity, "."); strings.Trim(fraction, "0") != "" {
			var discrete bool
			if err := t.QueryRow(ctx, `SELECT p.unit IN ('dona','piece','pcs') FROM tezroq.products p JOIN tezroq.variants v ON v.product_id=p.id WHERE v.organization_id=$1 AND v.store_id=$2 AND v.id=$3`, org, shop, m.Variant).Scan(&discrete); err != nil {
				return err
			}
			if discrete {
				return ErrInvalid
			}
		}
		var locked bool
		if err = t.QueryRow(ctx, `SELECT pg_try_advisory_xact_lock(hashtextextended($1,0))`, strings.Join([]string{org, shop, actor, m.Kind, key}, "/")).Scan(&locked); err != nil {
			return err
		}
		if !locked {
			return ErrPending
		}
		var prior []byte
		err = t.QueryRow(ctx, `SELECT request_hash FROM tezroq.stock_movements WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND kind=$4 AND request_key=$5 LIMIT 1`, org, shop, actor, m.Kind, key).Scan(&prior)
		if err == nil {
			if !bytes.Equal(prior, hash[:]) {
				return ErrConflict
			}
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		source := sites[0]
		if len(sites) == 2 && sites[1] < source {
			sites[0], sites[1] = sites[1], sites[0]
		}
		for _, site := range sites {
			args := []any{org, shop, site, m.Variant}
			if _, err = t.Exec(ctx, `INSERT INTO tezroq.stock_balances(organization_id,store_id,warehouse_id,variant_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, args...); err != nil {
				return err
			}
			hand, held := "0", "0"
			switch m.Kind {
			case "receipt", "return":
				hand = m.Quantity
			case "issue":
				hand = "-" + m.Quantity
			case "transfer":
				hand = m.Quantity
				if site == source {
					hand = "-" + hand
				}
			case "count":
				if err = t.QueryRow(ctx, `SELECT ($5::text::numeric-on_hand)::text FROM tezroq.stock_balances
 WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3 AND variant_id=$4 FOR UPDATE`, append(args, m.Quantity)...).Scan(&hand); err != nil {
					return err
				}
			case "reserve":
				held = m.Quantity
			case "release":
				held = "-" + m.Quantity
			case "handover":
				hand = "-" + m.Quantity
				held = hand
			default:
				return ErrInvalid
			}
			tag, err := t.Exec(ctx, `WITH changed AS (
 UPDATE tezroq.stock_balances SET on_hand=on_hand+$5::text::numeric,reserved=reserved+$6::text::numeric
 WHERE organization_id=$1 AND store_id=$2 AND warehouse_id=$3 AND variant_id=$4
 AND reserved+$6::text::numeric>=0 AND on_hand+$5::text::numeric>=reserved+$6::text::numeric
 RETURNING organization_id,store_id,warehouse_id,variant_id)
 INSERT INTO tezroq.stock_movements(organization_id,store_id,warehouse_id,variant_id,hand_delta,reserved_delta,actor_id,kind,request_key,request_hash)
 SELECT changed.*,$5::text::numeric,$6::text::numeric,$7,$8,$9,$10 FROM changed`, append(args, hand, held, actor, m.Kind, key, hash[:])...)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return ErrStock
			}
		}
		return nil
	})
}

// ReservationLine carries a distinct, stable movement key for retries.
type ReservationLine struct {
	Key, Warehouse, Variant, Quantity string
}

// Reserve rolls back all lines on failure, even if the caller commits tx.
func Reserve(ctx context.Context, tx pgx.Tx, actor, org, shop string, lines []ReservationLine) error {
	return ReserveWithTTL(ctx, tx, actor, org, shop, lines, 15*time.Minute)
}

// ReserveWithTTL uses database time. A retry never extends the original deadline.
func ReserveWithTTL(ctx context.Context, tx pgx.Tx, actor, org, shop string, lines []ReservationLine, ttl time.Duration) error {
	return reserveWithTTL(ctx, tx, actor, org, shop, lines, ttl, access.InventoryAdjust, nil, nil)
}

func reserveWithTTL(ctx context.Context, tx pgx.Tx, actor, org, shop string, lines []ReservationLine, ttl time.Duration, permission access.Action, result *string, slot *SlotRequest) error {
	if ttl.Microseconds() <= 0 || len(lines) == 0 {
		return ErrInvalid
	}
	ordered := slices.Clone(lines)
	keys := make(map[string]bool, len(lines))
	for i, line := range ordered {
		if keys[line.Key] {
			return ErrInvalid
		}
		keys[line.Key] = true
		var w, v pgtype.UUID
		if w.Scan(line.Warehouse) != nil || v.Scan(line.Variant) != nil {
			return ErrInvalid
		}
		ordered[i].Warehouse, ordered[i].Variant = w.String(), v.String()
	}
	slices.SortFunc(ordered, func(a, b ReservationLine) int {
		return cmp.Or(cmp.Compare(a.Warehouse, b.Warehouse), cmp.Compare(a.Variant, b.Variant), cmp.Compare(a.Key, b.Key))
	})
	return pgx.BeginFunc(ctx, tx, func(t pgx.Tx) error {
		for _, line := range ordered {
			m := Movement{Kind: "reserve", Warehouse: line.Warehouse, Variant: line.Variant, Quantity: line.Quantity}
			if err := apply(ctx, t, actor, org, shop, line.Key, m, permission); err != nil {
				return err
			}
		}
		body, _ := json.Marshal(ordered)
		var slotID, units any
		if slot != nil {
			slotID, units = slot.ID, slot.Units
			body, _ = json.Marshal(struct {
				Lines []ReservationLine
				Slot  SlotRequest
			}{ordered, *slot})
			// Serialize capacity checks. A competing snapshot transaction must
			// retry instead of reading stale occupancy after waiting.
			tag, err := t.Exec(ctx, `UPDATE tezroq.calendar_slots SET revision=revision+1
 WHERE organization_id=$1 AND store_id=$2 AND id=$3 AND starts_at>clock_timestamp()`, org, shop, slot.ID)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return ErrCapacity
			}
		}
		hash := sha256.Sum256(body)
		var id string
		err := t.QueryRow(ctx, `INSERT INTO tezroq.reservations(organization_id,store_id,actor_id,batch_hash,expires_at,slot_id,slot_units)
 VALUES($1,$2,$3,$4,clock_timestamp()+$5::bigint*interval '1 microsecond',$6,$7)
 ON CONFLICT DO NOTHING RETURNING id`, org, shop, actor, hash[:], ttl.Microseconds(), slotID, units).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			var active bool
			if err = t.QueryRow(ctx, `SELECT id,status='active' AND expires_at>clock_timestamp() FROM tezroq.reservations
 WHERE organization_id=$1 AND store_id=$2 AND actor_id=$3 AND batch_hash=$4`, org, shop, actor, hash[:]).Scan(&id, &active); err != nil {
				return err
			}
			if result != nil {
				*result = id
			}
			if !active {
				return ErrConflict
			}
			return nil
		}
		if err != nil {
			return err
		}
		if result != nil {
			*result = id
		}
		if slot != nil {
			var fits bool
			err = t.QueryRow(ctx, `SELECT sum(r.slot_units)<=s.capacity
 FROM tezroq.calendar_slots s JOIN tezroq.reservations r
 ON (r.organization_id,r.store_id,r.slot_id)=(s.organization_id,s.store_id,s.id)
 WHERE s.organization_id=$1 AND s.store_id=$2 AND s.id=$3 AND r.status<>'released'
 AND (r.status<>'active' OR r.expires_at>clock_timestamp())
 GROUP BY s.capacity`, org, shop, slot.ID).Scan(&fits)
			if err != nil {
				return err
			}
			if !fits {
				return ErrCapacity
			}
		}
		for _, line := range ordered {
			tag, err := t.Exec(ctx, `INSERT INTO tezroq.reservation_items(organization_id,store_id,reservation_id,movement_id)
 SELECT organization_id,store_id,$3,id FROM tezroq.stock_movements
 WHERE organization_id=$1 AND store_id=$2 AND actor_id=$4 AND kind='reserve' AND request_key=$5
 ON CONFLICT DO NOTHING`, org, shop, id, actor, line.Key)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return ErrConflict
			}
		}
		return nil
	})
}

// ReserveOrder permits only holds, with order access checked at every warehouse.
func ReserveOrder(ctx context.Context, tx pgx.Tx, actor, org, shop string, lines []ReservationLine) (string, error) {
	var id string
	err := reserveWithTTL(ctx, tx, actor, org, shop, lines, 15*time.Minute, access.OrderCreate, &id, nil)
	if err != nil {
		return "", err
	}
	return id, nil
}

var ErrCapacity = errors.New("calendar slot unavailable")

// SlotRequest uses the configured slot's smallest whole capacity unit.
type SlotRequest struct {
	ID    string
	Units int64
}

// ReserveScheduledOrder holds stock and calendar capacity under one order
// reservation. Expiry and cancellation free both via the same status change.
func ReserveScheduledOrder(ctx context.Context, tx pgx.Tx, actor, org, shop string, lines []ReservationLine, slot SlotRequest) (string, error) {
	var key pgtype.UUID
	if key.Scan(slot.ID) != nil || slot.Units <= 0 {
		return "", ErrInvalid
	}
	slot.ID = key.String()
	var id string
	if err := reserveWithTTL(ctx, tx, actor, org, shop, lines, 15*time.Minute, access.OrderCreate, &id, &slot); err != nil {
		return "", err
	}
	return id, nil
}
