package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/khafiy-labs/tezroq-app/database"
	"github.com/khafiy-labs/tezroq-app/internal/platform/events"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := database.Open(ctx, os.Getenv("DATABASE_URL"), database.Worker, os.Getenv("DB_REPLICAS"), 5*time.Second)
	if err != nil || pool.Ping(ctx) != nil {
		log.Fatal("worker database unavailable")
	}
	defer pool.Close()
	if err := events.Run(ctx, pool); err != nil {
		log.Fatal("event worker stopped")
	}
}
