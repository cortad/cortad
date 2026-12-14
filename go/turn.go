package cortad

import (
	"context"
	"io"
	"net/http"
	"reflect"
	"sync"
	"sync/atomic"
	"time"
)

const (
	mostCall      = 4 << 20  // a model call's request, or its response, kept up to here
	mostHeld      = 64 << 20 // every call's bytes waiting to go, together
	mostDelivered = 128 << 10
	mostBody      = 256 << 10
	mostCalls     = 64
	mostSteps     = 200
	lateCalls     = 30 * time.Second
	// A request that stays open (a websocket, a long poll) has served one turn once its model calls
	// have been quiet this long; the next call begins another.
	quiet = 10 * time.Second
)

var held atomic.Int64

// buffer keeps bytes up to its own limit and the process's, and records that it stopped.
type buffer struct {
	b   []byte
	cut bool
}

func (b *buffer) add(p []byte, most int) {
	if len(p) == 0 {
		return
	}
	room := most - len(b.b)
	if room <= 0 {
		b.cut = true
		return
	}
	if len(p) > room {
		p, b.cut = p[:room], true
	}
	if held.Add(int64(len(p))) > mostHeld {
		held.Add(-int64(len(p)))
		b.cut = true
		return
	}
	b.b = append(b.b, p...)
}

// readFrom keeps what r holds; size, when known, is how much that is.
func (b *buffer) readFrom(r io.Reader, most int, size int64) {
	if size > 0 && size <= int64(most) && b.b == nil {
		b.b = make([]byte, 0, size)
	}
	chunk := make([]byte, 4<<10)
	for {
		n, err := r.Read(chunk)
		b.add(chunk[:n], most)
		if err != nil || b.cut {
			return
		}
	}
}

// take hands the bytes over and gives their room back.
func (b *buffer) take() []byte {
	out := b.b
	held.Add(-int64(len(out)))
	b.b = nil
	return out
}

type problem struct {
	Name    string `json:"name,omitempty"`
	Message string `json:"message,omitempty"`
	Status  int    `json:"status,omitempty"`
}

type step struct {
	Kind   string `json:"kind"`
	Method string `json:"method"`
	Host   string `json:"host"`
	Path   string `json:"path"`
	Status int    `json:"status"`
	Start  int64  `json:"start"`
	End    int64  `json:"end,omitempty"`
}

// A model call as it crossed the network.
type call struct {
	mu                sync.Mutex
	host, path        string
	start, first, end time.Time
	status            int
	typ, enc          string
	sent, got         buffer
	failure           *problem
	done, taken       bool
}

func (c *call) keepSent(p []byte) {
	c.mu.Lock()
	if !c.taken {
		c.sent.add(p, mostCall)
	}
	c.mu.Unlock()
}

// One request the app served, or one model call made outside any.
type turn struct {
	// The request's own context, for a turn Handler opened: the turn is the context its handler
	// sees, so finding it from a model call costs one comparison.
	context.Context
	w writer

	mu                                                 sync.Mutex
	id                                                 string
	start, end                                         time.Time
	user, userSource, conversation, conversationSource string
	visit                                              string
	status                                             int
	aborted                                            bool
	failure                                            *problem
	calls                                              []*call
	steps                                              []step
	pending                                            int
	closed, queued, socket                             bool
	last                                               time.Time
	answering                                          atomic.Bool
	delivered, body                                    buffer
	deliveredType                                      string
	// root is the request's first turn, for a turn that follows it (later, or the next turn of a
	// request watched without Handler). The words the app hid (Hide) are held on the root alone, for
	// every turn of the request, and never sent.
	root   *turn
	hidden []string
	// req is the request a Handler turn answers, and once the handler returns a copy of the parts its
	// ids are read from. They are read once, when the turn is encoded or a later call needs them.
	req *http.Request
	// encoded is the turn as it crosses the wire, made once by the sender: encoding takes the turn's
	// bytes, so a retried or carried-over turn sends what it encoded the first time.
	encoded []byte
	sealed  bool
}

func newTurn() *turn { return &turn{start: time.Now()} }

// Value is the turn itself for turnKey and the request's context for anything else.
func (t *turn) Value(key any) any {
	if key == (turnKey{}) {
		return t
	}
	return t.Context.Value(key)
}

func (t *turn) begin(c *call) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.queued || len(t.calls) >= mostCalls {
		return false
	}
	t.calls = append(t.calls, c)
	t.pending++
	t.answering.Store(true)
	return true
}

func (t *turn) callEnded() {
	t.mu.Lock()
	t.pending--
	t.last = time.Now()
	ready := t.readyLocked()
	t.mu.Unlock()
	if ready {
		enqueue(t)
	}
}

func (t *turn) addStep(s step) {
	t.mu.Lock()
	if !t.queued && len(t.steps) < mostSteps {
		t.steps = append(t.steps, s)
	}
	t.mu.Unlock()
}

// deliver keeps what the app wrote to the person once the turn's first model call began.
func (t *turn) deliver(p []byte, typ string) {
	if !t.answering.Load() {
		return
	}
	t.mu.Lock()
	if !t.queued {
		if t.deliveredType == "" {
			t.deliveredType = typ
		}
		t.delivered.add(p, mostDelivered)
	}
	t.mu.Unlock()
}

// close ends the turn. It goes once its calls have, or lateCalls after. A turn that called no model
// keeps nothing and waits for a call the app makes with the request's context after answering, from
// a goroutine it started; with none, it is let go with the context.
func (t *turn) close() {
	t.mu.Lock()
	if t.closed {
		t.mu.Unlock()
		return
	}
	t.closed = true
	t.end = time.Now()
	if len(t.calls) == 0 {
		t.delivered.take()
		t.body.take()
		t.mu.Unlock()
		return
	}
	ready := t.readyLocked()
	late := !ready && t.pending > 0
	t.mu.Unlock()
	if ready {
		enqueue(t)
	} else if late {
		time.AfterFunc(lateCalls, func() {
			t.mu.Lock()
			send := !t.queued
			t.queued = true
			t.mu.Unlock()
			if send {
				enqueue(t)
			}
		})
	}
}

func (t *turn) readyLocked() bool {
	if !t.closed || t.pending > 0 || t.queued {
		return false
	}
	t.queued = true
	return true
}

// inferred reads the request's ids into the turn, once; t.mu is held.
func (t *turn) inferred(userHeader string) {
	if t.req != nil {
		inferRequest(t, t.req, userHeader)
		t.req = nil
	}
}

// later is the turn for a call made with a request's context once the request's own turn can take no
// more (it has gone, it is full, or the request became a socket): a turn of the call's own, for the
// same person and conversation, with the words hidden on the request.
func (t *turn) later() *turn {
	n := newTurn()
	n.closed = true
	n.root = t
	t.mu.Lock()
	if w := current.Load(); w != nil {
		t.inferred(w.userHeader)
	}
	n.user, n.userSource, n.conversation, n.conversationSource, n.visit = t.user, t.userSource, t.conversation, t.conversationSource, t.visit
	t.mu.Unlock()
	return n
}

// request is the turn that holds the request's hidden words.
func (t *turn) request() *turn {
	if t.root != nil {
		return t.root
	}
	return t
}

// hiddenLocked is a copy of the words hidden on the request, as they stand when the turn is encoded;
// t.mu is held. A turn's lock is always taken before its root's.
func (t *turn) hiddenLocked() []string {
	r := t.request()
	if r != t {
		r.mu.Lock()
		defer r.mu.Unlock()
	}
	return append([]string(nil), r.hidden...)
}

// live is the turn while it can take another call: not a hijacked socket's, not full, not done.
func (t *turn) live() *turn {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.socket || t.queued || len(t.calls) >= mostCalls || (t.pending == 0 && len(t.calls) > 0 && time.Since(t.last) > quiet) {
		return nil
	}
	return t
}

func enqueue(t *turn) {
	if w := current.Load(); w != nil {
		w.push(t)
		return
	}
	t.release()
}

// release gives back every byte the turn held, unsent.
func (t *turn) release() {
	t.mu.Lock()
	t.delivered.take()
	t.body.take()
	t.req = nil
	calls := t.calls
	t.mu.Unlock()
	for _, c := range calls {
		c.mu.Lock()
		c.taken = true
		c.sent.take()
		c.got.take()
		c.mu.Unlock()
	}
}

type turnKey struct{}

// The turn opened for each server request a model call came from without Handler, by the request's
// Done channel; a goroutine waits on that channel and closes the request's last turn when it ends.
var (
	byRequestMu sync.Mutex
	byRequest   = map[<-chan struct{}]*turn{}
)

// turnIn is the turn a context belongs to: the one Handler opened, else one opened for the server
// request the context came from. A model call outside any request is a turn of its own.
func turnIn(ctx context.Context) *turn {
	if ctx == nil {
		return nil
	}
	if t, _ := ctx.Value(turnKey{}).(*turn); t != nil {
		return t.joined()
	}
	req := serverContext(ctx)
	if req == nil {
		return nil
	}
	if t, _ := req.Value(turnKey{}).(*turn); t != nil {
		return t.joined()
	}
	done := req.Done()
	if done == nil {
		return nil
	}
	byRequestMu.Lock()
	t, seen := byRequest[done]
	if seen && t.live() != nil {
		byRequestMu.Unlock()
		return t
	}
	next := newTurn()
	if seen {
		next.root = t.request()
	}
	byRequest[done] = next
	byRequestMu.Unlock()
	if seen {
		t.close()
	} else {
		go func() {
			<-done
			byRequestMu.Lock()
			last := byRequest[done]
			delete(byRequest, done)
			byRequestMu.Unlock()
			last.close()
		}()
	}
	return next
}

// joined is the turn a call made with a Handler request's context belongs to.
func (t *turn) joined() *turn {
	if live := t.live(); live != nil {
		return live
	}
	return t.later()
}

func turnFor(ctx context.Context, model bool) *turn {
	if t := turnIn(ctx); t != nil {
		return t
	}
	if !model {
		return nil
	}
	t := newTurn()
	t.closed = true
	return t
}

var requestType = reflect.TypeOf((*http.Request)(nil))

// serverContext is the context of the request the app is serving: ctx itself when it comes from
// net/http's server, or the request a framework's own context holds in an exported Request field
// (gin's *gin.Context, passed as a context.Context).
func serverContext(ctx context.Context) context.Context {
	if ctx.Value(http.ServerContextKey) != nil {
		return ctx
	}
	v := reflect.ValueOf(ctx)
	if v.Kind() != reflect.Pointer || v.IsNil() || v.Elem().Kind() != reflect.Struct {
		return nil
	}
	f := v.Elem().FieldByName("Request")
	if !f.IsValid() || f.Type() != requestType || f.IsNil() || !f.CanInterface() {
		return nil
	}
	inner := f.Interface().(*http.Request).Context()
	if inner.Value(http.ServerContextKey) == nil {
		return nil
	}
	return inner
}
