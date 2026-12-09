package cortad

import (
	"net/http"
	"os"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	idle = 5 * time.Millisecond
	os.Exit(m.Run())
}

// reset puts the package back as a process starts, between tests.
func reset() {
	if w := current.Load(); w != nil {
		w.mu.Lock()
		queued := w.queue
		w.queue = nil
		w.mu.Unlock()
		for _, t := range queued {
			t.release()
		}
	}
	held.Store(0)
	current.Store(nil)
	refused.Store(false)
	lookAt.Store(0)
	warned.Range(func(k, _ any) bool { warned.Delete(k); return true })
	byRequestMu.Lock()
	byRequest = map[<-chan struct{}]*turn{}
	byRequestMu.Unlock()
	outboundOff.Store(false)
	serverOff.Store(false)
}

func defaultTransport() http.RoundTripper { return http.DefaultClient.Transport }
