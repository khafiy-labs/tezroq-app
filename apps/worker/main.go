package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/khafiy-labs/tezroq-app/database"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := database.Open(ctx, os.Getenv("DATABASE_URL"), database.Worker, os.Getenv("DB_REPLICAS"), 5*time.Second)
	if err != nil || pool.Ping(ctx) != nil {
		log.Fatal("worker database unavailable")
	}
	defer pool.Close()
	// Job processing starts in B07.
	<-ctx.Done()
}
