package main

import (
	"context"
	"github.com/khafiy-labs/tezroq-app/internal/startup"
	"log"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/khafiy-labs/tezroq-app/database"
	"github.com/khafiy-labs/tezroq-app/internal/commerce/inventory"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events"
)

func main() {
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
	var tasks sync.WaitGroup
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if _, err := pool.Exec(ctx, "SELECT tezroq.cleanup_login()"); err != nil {
					log.Print("login cleanup failed")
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
					log.Print("sales export failed")
				}
			}
		}
	})
	startup.Go(&tasks, stop, func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			rows, err := pool.Query(ctx, "SELECT shop_id::text,day_checked::text FROM tezroq.report_alerts()")
			if err == nil {
				for rows.Next() {
					var shop, day string
					if err = rows.Scan(&shop, &day); err != nil {
						break
					}
					log.Printf("CRITICAL journal discrepancy store=%s day=%s", shop, day)
				}
				rows.Close()
				err = rows.Err()
			}
			if err != nil {
				log.Print("daily report reconciliation failed")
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
				if inventory.Sweep(ctx, pool) != nil {
					log.Print("reservation sweep failed")
				}
			}
		}
	})
	if err := events.Run(ctx, pool, cfg.Token, cfg.Send); err != nil {
		stop()
		tasks.Wait()
		log.Fatal("event worker stopped")
	}
}
