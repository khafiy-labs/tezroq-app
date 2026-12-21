// Command migrate applies the embedded Goose migrations as tezroq_migrate.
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
	pool, err := database.Open(ctx, os.Getenv("DATABASE_URL"), database.Migrator, "1", 15*time.Minute)
	if err != nil {
		log.Fatal("invalid migration database configuration")
	}
	defer pool.Close()
	if err := database.Migrate(ctx, pool); err != nil {
		log.Fatal(err)
	}
	log.Print("migrations applied")
}
