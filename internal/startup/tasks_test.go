package startup

import (
	"context"
	"sync"
	"testing"
)

func TestPanicStopsGroup(t *testing.T) {
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	var tasks sync.WaitGroup
	Go(&tasks, stop, func() { panic("sensitive") })
	tasks.Wait()
	if ctx.Err() == nil {
		t.Fatal("missing cancellation")
	}
}
