package startup

import (
	"context"
	"log"
	"sync"
)

// Go cancels sibling tasks on panic without logging potentially sensitive values.
func Go(group *sync.WaitGroup, stop context.CancelFunc, task func()) {
	group.Go(func() {
		defer func() {
			if recover() != nil {
				log.Print("background task panicked, shutting down")
				stop()
			}
		}()
		task()
	})
}
