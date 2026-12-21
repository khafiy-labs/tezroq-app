// Package events delivers committed outbox entries to a durable receipt consumer.
package events

import (
	"context"
	"errors"
	"expvar"
	"fmt"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/khafiy-labs/tezroq-app/database/transaction"
	"github.com/khafiy-labs/tezroq-app/internal/integrations"
	"log/slog"
	"math/rand/v2"
	"strconv"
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
	pool  *pgxpool.Pool
	token string
	send  integrations.Send
}

func (w *receiver) Work(ctx context.Context, job *river.Job[Receipt]) error {
	var org, store, kind string
	var complete bool
	err := transaction.WithinRetryableTx(ctx, w.pool, func(tx pgx.Tx) error {
		// Never accept tenant identifiers from the job.
		if err := tx.QueryRow(ctx, `SELECT organization_id::text,store_id::text,kind FROM tezroq.outbox
 WHERE id=$1 AND dispatched_at IS NOT NULL`, job.Args.EventID).Scan(&org, &store, &kind); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, org, store); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO tezroq.inbox(organization_id,store_id,event_id,consumer)
 VALUES ($1,$2,$3,'receipt') ON CONFLICT (consumer,event_id) DO NOTHING`, org, store, job.Args.EventID)
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `SELECT completed_at IS NOT NULL FROM tezroq.inbox WHERE consumer='receipt' AND event_id=$1`, job.Args.EventID).Scan(&complete)
	})
	if err != nil || complete {
		return err
	}
	if kind == "product.quota_consumed.v1" {
		if err := w.notify(ctx, org, store, job.Args.EventID); err != nil {
			return err
		}
	}
	return transaction.WithinRetryableTx(ctx, w.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, org, store); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE tezroq.inbox SET completed_at=now() WHERE consumer='receipt' AND event_id=$1 AND completed_at IS NULL`, job.Args.EventID)
		return err
	})
}

func New(pool *pgxpool.Pool) (*river.Client[pgx.Tx], error) {
	return newClient(pool, "", nil)
}
func newClient(pool *pgxpool.Pool, token string, send integrations.Send) (*river.Client[pgx.Tx], error) {
	workers := river.NewWorkers()
	river.AddWorker(workers, &receiver{pool: pool, token: token, send: send})
	return river.NewClient(riverpgxv5.New(pool), &river.Config{
		Schema: "jobs", Workers: workers, Queues: map[string]river.QueueConfig{river.QueueDefault: {MaxWorkers: 4}},
		MaxAttempts: maxAttempts, JobTimeout: 15 * time.Second,
		PollOnly: true, Logger: slog.Default(),
	})
}

func Dispatch(ctx context.Context, pool *pgxpool.Pool, client *river.Client[pgx.Tx]) error {
	return transaction.WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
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

func Run(ctx context.Context, pool *pgxpool.Pool, token string, send integrations.Send) error {
	client, err := newClient(pool, token, send)
	if err != nil {
		return err
	}
	failures, unsubscribe := client.Subscribe(river.EventKindJobFailed)
	defer unsubscribe()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	// Compose starts the worker before migrations. Keep polling until the
	// queue is ready, then use the same ticker to drain pending batches.
	started := false
	for {
		select {
		case <-ctx.Done():
			return nil
		case event, ok := <-failures:
			if !ok {
				return nil
			}
			if event.Job.State == "discarded" {
				discarded.Add(1)
				slog.Error("River job discarded", "job_id", event.Job.ID, "attempt", event.Job.Attempt, "discarded_total", discarded.Value())
			}
		case <-ticker.C:
			if err := Dispatch(ctx, pool, client); err != nil {
				slog.Warn("outbox dispatch failed", "cause", Cause(err))
				continue
			}
			if _, err := pool.Exec(ctx, "UPDATE jobs.monitor SET dispatched=clock_timestamp()"); err != nil {
				slog.Warn("dispatch heartbeat failed")
			}
			if !started {
				if err := client.Start(ctx); err != nil {
					return err
				}
				defer func() {
					drain, cancel := context.WithTimeout(context.Background(), 20*time.Second)
					defer cancel()
					if client.Stop(drain) != nil {
						slog.Error("River shutdown timed out")
					}
				}()
				started = true
			}
		}
	}
}

const maxAttempts = 8

func retryDelay(attempt int) time.Duration {
	base := time.Minute << min(max(attempt-1, 0), maxAttempts-1)
	return base + rand.N(base/2)
}

func (*receiver) NextRetry(job *river.Job[Receipt]) time.Time {
	return time.Now().Add(retryDelay(job.Attempt))
}

// Replay is for trusted worker maintenance. Require the operator's authorized
// store to match the persisted event. Only one caller can claim a discard.
func Replay(ctx context.Context, pool *pgxpool.Pool, jobID int64, org, store, actor, request string) error {
	return transaction.WithinRetryableTx(ctx, pool, func(tx pgx.Tx) error {
		var event string
		err := tx.QueryRow(ctx, `UPDATE jobs.river_job j SET state='available',attempt=0,
 max_attempts=$4,finalized_at=NULL,scheduled_at=now()
 FROM tezroq.outbox o WHERE j.id=$1 AND j.kind='event_receipt' AND j.state='discarded'
 AND j.args->>'event_id'=o.id::text AND o.dispatched_at IS NOT NULL
 AND o.organization_id=$2 AND o.store_id=$3 RETURNING o.id::text`, jobID, org, store, maxAttempts).Scan(&event)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, `SELECT set_config('app.organization_id',$1,true),set_config('app.store_id',$2,true)`, org, store); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `SELECT tezroq.audit_replay($1,$2,$3,$4)`, actor, request, event, jobID)
		return err
	})
}

// PaymentProvider uses the same durable operation key for lookup and submission.
// Only a definitive negative lookup permits submission, including after replay.
type PaymentProvider interface {
	Lookup(ctx context.Context, key string) (PaymentStatus, error)
	Submit(ctx context.Context, key string) error
}
type PaymentStatus int

const (
	Unknown PaymentStatus = iota
	Absent
	Applied
)

func EnsurePayment(ctx context.Context, p PaymentProvider, key string) error {
	if key == "" {
		return errors.New("missing operation key")
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	status, err := p.Lookup(ctx, key)
	if err != nil {
		return err
	}
	switch status {
	case Applied:
		return nil
	case Absent:
		if err := ctx.Err(); err != nil {
			return err
		}
		return p.Submit(ctx, key)
	default:
		return errors.New("payment unresolved")
	}
}

var discarded = expvar.NewInt("river_discarded_total")

// Cause keeps connection strings, SQL details and provider data out of logs.
func Cause(err error) string {
	var pg *pgconn.PgError
	if errors.As(err, &pg) {
		return "SQLSTATE " + pg.Code
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "timeout"
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return "no matching row"
	}
	return fmt.Sprintf("%T", err)
}

func ReplayCommand(ctx context.Context, pool *pgxpool.Pool, args []string) error {
	if len(args) != 6 || args[0] != "replay" {
		return errors.New("usage: worker replay JOB_ID ORG_ID STORE_ID ACTOR_ID REQUEST_ID")
	}
	job, err := strconv.ParseInt(args[1], 10, 64)
	if err != nil || job <= 0 {
		return errors.New("invalid job ID")
	}
	return Replay(ctx, pool, job, args[2], args[3], args[4], args[5])
}
