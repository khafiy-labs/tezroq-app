package main

import (
	"context"
	"github.com/khafiy-labs/tezroq-app/internal/startup"
	"log"
	"log/slog"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/khafiy-labs/tezroq-app/database"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/cart"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/payment"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events"
	"github.com/khafiy-labs/tezroq-app/internal/platform/operator"
	"github.com/khafiy-labs/tezroq-app/internal/platform/plan"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)

	cfg, err := startup.Load()
	if err != nil {
		log.Fatal(err)
	}
	pool, err := database.Open(ctx, cfg.Database, database.Worker, cfg.Replicas, 5*time.Second)
	if err != nil || pool.Ping(ctx) != nil {
		log.Fatal("worker database unavailable")
	}
	defer pool.Close()
	if len(os.Args) > 1 {
		if err := events.ReplayCommand(ctx, pool, os.Args[1:]); err != nil {
			log.Fatal("replay failed: ", events.Cause(err))
		}
		return
	}
	var tasks sync.WaitGroup
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if _, err := pool.Exec(ctx, "SELECT tezroq.cleanup_receipts()"); err != nil {
					log.Print("receipt cleanup failed: ", events.Cause(err))
				}
				if _, err := pool.Exec(ctx, "SELECT tezroq.cleanup_login()"); err != nil {
					log.Print("login cleanup failed: ", events.Cause(err))
				}
			}
		}
	})
	defer tasks.Wait()
	defer stop()
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if _, err := pool.Exec(ctx, "SELECT tezroq.prepare_export()"); err != nil {
					log.Print("sales export failed: ", events.Cause(err))
				}
			}
		}
	})
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			var journal int64
			err := pool.QueryRow(ctx, "UPDATE jobs.monitor SET stock=tezroq.stock_alerts(),journal=(SELECT count(*) FROM tezroq.report_alerts()) RETURNING journal").Scan(&journal)
			if journal > 0 {
				slog.Error("journal discrepancy", "count", journal)
			}
			if err == nil {
				ticker.Reset(time.Hour)
			} else {
				ticker.Reset(time.Minute)
			}
			if err != nil {
				log.Print("daily report reconciliation failed: ", events.Cause(err))
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			if err := operator.RefreshStats(ctx, pool); err != nil && ctx.Err() == nil {
				log.Print("platform statistics failed: ", events.Cause(err))
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(10 * time.Minute)
		defer ticker.Stop()
		for {
			drift, err := plan.Reconcile(ctx, pool)
			if drift > 0 {
				slog.Error("plan discrepancy", "count", drift)
			}
			if err != nil && ctx.Err() == nil {
				log.Print("plan reconciliation failed: ", events.Cause(err))
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	})
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if err := inventory.Sweep(ctx, pool); err != nil {
					log.Print("reservation sweep failed: ", events.Cause(err))
				}
				if err := payment.SweepReceiptReviews(ctx, pool); err != nil {
					log.Print("receipt review sweep failed: ", events.Cause(err))
				}
				if err := cart.SweepPickups(ctx, pool); err != nil {
					log.Print("pickup sweep failed: ", events.Cause(err))
				}
			}
		}
	})
	if err := events.Run(ctx, pool, cfg.Token, cfg.Send); err != nil {
		stop()
		tasks.Wait()
		log.Fatal("event worker stopped: ", events.Cause(err))
	}
}
