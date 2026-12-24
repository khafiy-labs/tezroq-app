package quote

import (
	"context"
	"encoding/json"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

var ErrReadyDate = errors.New("agreed date has passed")
var ErrProductionNotReady = errors.New("production review not complete")

// WorkTerms is the non-private part of the accepted agreement. The requested
// date is the buyer's wish, never a reservation or an automatic promise.
type WorkTerms struct {
	RequestedDate string     `json:"requested_date,omitempty"`
	ReadyAt       *time.Time `json:"ready_at,omitempty"`
	Scheduled     bool       `json:"scheduled"`
	CustomLines   []WorkLine `json:"custom_lines,omitempty"`
}
type WorkLine struct {
	Name     string `json:"name"`
	Quantity string `json:"quantity"`
	Unit     string `json:"unit"`
	Total    string `json:"total_minor"`
}
type WorkHistory struct {
	Version int       `json:"version"`
	Status  string    `json:"status"`
	Reason  *string   `json:"reason,omitempty"`
	At      time.Time `json:"at"`
	Legacy  bool      `json:"legacy_snapshot,omitempty"`
}
type ProductionView struct {
	ID      string        `json:"id"`
	Version int           `json:"version"`
	Status  string        `json:"status"`
	History []WorkHistory `json:"history"`
}

// orderAgreement reads only the immutable current accepted version. Caller
// has already authorized the order. No buyer contact details are exposed.
func orderAgreement(ctx context.Context, tx pgx.Tx, org, shop, order string) (*Agreement, error) {
	var raw []byte
	e := tx.QueryRow(ctx, `SELECT v.agreement FROM tezroq.quotes q JOIN tezroq.quote_versions v ON (v.organization_id,v.store_id,v.quote_id,v.version)=(q.organization_id,q.store_id,q.id,q.version)
 WHERE q.organization_id=$1 AND q.store_id=$2 AND q.order_id=$3 AND v.agreement IS NOT NULL`, org, shop, order).Scan(&raw)
	if errors.Is(e, pgx.ErrNoRows) {
		return nil, nil
	}
	if e != nil {
		return nil, e
	}
	var a Agreement
	if e = json.Unmarshal(raw, &a); e != nil {
		return nil, e
	}
	return &a, nil
}
func TermsForOrder(ctx context.Context, tx pgx.Tx, org, shop, order string) (*WorkTerms, error) {
	a, e := orderAgreement(ctx, tx, org, shop, order)
	if e != nil || a == nil {
		return nil, e
	}
	out := &WorkTerms{RequestedDate: a.RequestedDate, ReadyAt: &a.ReadyAt, Scheduled: a.SlotID != ""}
	for _, l := range a.Lines {
		if l.Variant == "" {
			out.CustomLines = append(out.CustomLines, WorkLine{Name: l.Name, Quantity: strconv.Itoa(l.Quantity), Unit: l.Unit, Total: strconv.FormatInt(l.UnitPrice*int64(l.Quantity)-l.Discount, 10)})
		}
	}
	return out, nil
}

// VerifyOrderDate is run under the order lock before confirming. A manually
// agreed time in the past needs explicit resolution; nothing is silently
// promised or rebooked. Calendar capacity is checked separately.
func VerifyOrderDate(ctx context.Context, tx pgx.Tx, org, shop, order string) error {
	a, e := orderAgreement(ctx, tx, org, shop, order)
	if e != nil || a == nil {
		return e
	}
	var valid bool
	e = tx.QueryRow(ctx, `SELECT $1::timestamptz>clock_timestamp() AND ($2='' OR EXISTS(
 SELECT 1 FROM tezroq.calendar_slots s WHERE s.organization_id=$3 AND s.store_id=$4 AND s.id::text=$2 AND s.starts_at=$1::timestamptz))`, a.ReadyAt, a.SlotID, org, shop).Scan(&valid)
	if e == nil && !valid {
		return ErrReadyDate
	}
	return e
}
func ProductionForOrder(ctx context.Context, tx pgx.Tx, org, shop, order string) (*ProductionView, error) {
	var p ProductionView
	e := tx.QueryRow(ctx, `SELECT id::text,version,status FROM tezroq.production_tasks WHERE organization_id=$1 AND store_id=$2 AND order_id=$3`, org, shop, order).Scan(&p.ID, &p.Version, &p.Status)
	if errors.Is(e, pgx.ErrNoRows) {
		return nil, nil
	}
	if e != nil {
		return nil, e
	}
	rows, e := tx.Query(ctx, `SELECT version,status,reason,created_at,legacy_snapshot FROM tezroq.production_task_history WHERE organization_id=$1 AND store_id=$2 AND task_id=$3 ORDER BY version`, org, shop, p.ID)
	if e != nil {
		return nil, e
	}
	p.History, e = pgx.CollectRows(rows, pgx.RowToStructByPos[WorkHistory])
	return &p, e
}
func RequireProductionReady(ctx context.Context, tx pgx.Tx, org, shop, order string) error {
	var status string
	e := tx.QueryRow(ctx, `SELECT status FROM tezroq.production_tasks WHERE organization_id=$1 AND store_id=$2 AND order_id=$3 FOR UPDATE`, org, shop, order).Scan(&status)
	if errors.Is(e, pgx.ErrNoRows) {
		return nil
	}
	if e != nil {
		return e
	}
	if status != "ready" {
		return ErrProductionNotReady
	}
	return nil
}
