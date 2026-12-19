// Package events delivers committed outbox entries to a durable receipt consumer.
package events

import (
	"context"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

type Receipt struct {
	EventID string `json:"event_id"`
}

func (Receipt) Kind() string { return "event_receipt" }

type receiver struct {
	river.WorkerDefaults[Receipt]
	pool *pgxpool.Pool
}

func (w *receiver) Work(ctx context.Context, job *river.Job[Receipt]) error {
	return pgx.BeginFunc(ctx, w.pool, func(tx pgx.Tx) error {
		// Never accept tenant identifiers from the job.
		var org, store string
		if err := tx.QueryRow(ctx, `SELECT organization_id::text,store_id::text FROM tezroq.outbox
 WHERE id=$1 AND dispatched_at IS NOT NULL`, job.Args.EventID).Scan(&org, &store); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, org, store); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO tezroq.inbox(organization_id,store_id,event_id,consumer)
 VALUES ($1,$2,$3,'receipt') ON CONFLICT (consumer,event_id) DO NOTHING`, org, store, job.Args.EventID)
		return err
	})
}

func New(pool *pgxpool.Pool) (*river.Client[pgx.Tx], error) {
	workers := river.NewWorkers()
	river.AddWorker(workers, &receiver{pool: pool})
	return river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema: "jobs", Workers: workers, Queues: map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: 4}},
		PollOnly: true, Logger: slog.New(slog.DiscardHandler),
	})
}

func Dispatch(ctx context.Context, pool *pgxpool.Pool, client *river.Client[pgx.Tx]) error {
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id::text FROM tezroq.outbox WHERE dispatched_at IS NULL
 ORDER BY created_at,id LIMIT 100 FOR UPDATE SKIP LOCKED`)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		for _, id := range ids {
			if _, err = client.InsertTx(ctx, tx, Receipt{id}, nil); err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, "UPDATE tezroq.outbox SET dispatched_at=now() WHERE id=$1", id); err != nil {
				return err
			}
		}
		return nil
	})
}

func Run(ctx context.Context, pool *pgxpool.Pool) error {
	client, err := New(pool)
	if err != nil {
		return err
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	// Compose starts the worker before migrations. Keep polling until the
	// queue is ready, then use the same ticker to drain pending batches.
	started := false
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			if err := Dispatch(ctx, pool, client); err != nil {
				slog.Warn("outbox dispatch failed")
				continue
			}
			if !started {
				if err := client.Start(ctx); err != nil {
					return err
				}
				defer client.Stop(context.Background())
				started = true
			}
		}
	}
}
