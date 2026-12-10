package cortad

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
)

var serverOff atomic.Bool

// Handler opens a turn for each request h serves, so Deming also knows who asked, in which
// conversation, what they received and how the request ended. Without it, model calls made with the
// request's context are still one turn per request.
func Handler(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t, rw, req := opened(w, r)
		if t == nil {
			h.ServeHTTP(w, r)
			return
		}
		served := false
		defer func() {
			if !served {
				t.failure = &problem{Name: "panic", Message: "the handler panicked"}
			}
			settled(t, rw, req, served)
		}()
		h.ServeHTTP(rw, req)
		served = true
	})
}

func opened(w http.ResponseWriter, r *http.Request) (t *turn, rw http.ResponseWriter, req *http.Request) {
	if serverOff.Load() || !on() {
		return nil, nil, nil
	}
	defer guard(&serverOff, "incoming requests")
	if _, nested := r.Context().Value(turnKey{}).(*turn); nested {
		return nil, nil, nil
	}
	t = newTurn()
	t.Context = r.Context()
	req = r.WithContext(t)
	if r.Body != nil && r.Body != http.NoBody && strings.Contains(r.Header.Get("Content-Type"), "json") && r.ContentLength <= mostBody {
		req.Body = &bodyTap{ReadCloser: r.Body, t: t}
	}
	return t, wrapWriter(w, t), req
}

func settled(t *turn, rw http.ResponseWriter, req *http.Request, served bool) {
	defer t.close()
	defer guard(&serverOff, "incoming requests")
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.calls) == 0 {
		return
	}
	t.status = statusOf(rw)
	if t.status == 0 {
		t.status = http.StatusOK
	}
	t.aborted = served && req.Context().Err() != nil
	if w := current.Load(); w != nil {
		inferRequest(t, req, w.userHeader)
	}
}

type bodyTap struct {
	io.ReadCloser
	t *turn
}

func (b *bodyTap) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if n > 0 {
		b.t.mu.Lock()
		b.t.body.add(p[:n], mostBody)
		b.t.mu.Unlock()
	}
	return n, err
}

// writer passes everything to the server's own ResponseWriter and keeps a copy of what the app wrote
// once its first model call began. It offers exactly the interfaces the writer it wraps offers, so a
// framework that type-asserts one (gin's CloseNotify, a websocket upgrade's Hijack) gets what it
// would have.
type writer struct {
	http.ResponseWriter
	t      *turn
	status int
}

func (w *writer) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *writer) Write(p []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	if w.t.answering.Load() {
		w.keep(p)
	}
	return w.ResponseWriter.Write(p)
}

func (w *writer) keep(p []byte) {
	defer guard(&serverOff, "incoming requests")
	w.t.deliver(p, w.Header().Get("Content-Type"))
}

func (w *writer) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *writer) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *writer) inner() *writer { return w }

type unwrapped interface{ inner() *writer }

func statusOf(rw http.ResponseWriter) int {
	if u, ok := rw.(unwrapped); ok {
		return u.inner().status
	}
	return 0
}

// The four optional interfaces a server's ResponseWriter may offer, each passed through on its own,
// and wrapWriter offers the same set the wrapped writer does.
type hijacks struct{ w *writer }

// Hijack hands the connection to the app: a websocket's messages are no longer this request's
// turn, so each model call made on it is a turn of its own.
func (h hijacks) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h.w.t.mu.Lock()
	h.w.t.socket = true
	h.w.t.mu.Unlock()
	return h.w.ResponseWriter.(http.Hijacker).Hijack()
}

type readsFrom struct{ w *writer }

// ReadFrom copies through Write while the answer is kept, and lets the server copy from a file
// without a buffer otherwise.
func (r readsFrom) ReadFrom(src io.Reader) (int64, error) {
	if r.w.t.answering.Load() {
		return io.Copy(struct{ io.Writer }{r.w}, src)
	}
	if r.w.status == 0 {
		r.w.status = http.StatusOK
	}
	return r.w.ResponseWriter.(io.ReaderFrom).ReadFrom(src)
}

type notifies struct{ w *writer }

// CloseNotify is deprecated, but frameworks still call it unchecked, gin's streaming among them.
func (n notifies) CloseNotify() <-chan bool {
	return n.w.ResponseWriter.(http.CloseNotifier).CloseNotify() //nolint:staticcheck
}

type pushes struct{ w *writer }

func (p pushes) Push(target string, opts *http.PushOptions) error {
	return p.w.ResponseWriter.(http.Pusher).Push(target, opts)
}

func wrapWriter(rw http.ResponseWriter, t *turn) http.ResponseWriter {
	w := &t.w
	w.ResponseWriter, w.t = rw, t
	h, r, n, p := hijacks{w}, readsFrom{w}, notifies{w}, pushes{w}
	set := 0
	if _, ok := rw.(http.Hijacker); ok {
		set |= 8
	}
	if _, ok := rw.(io.ReaderFrom); ok {
		set |= 4
	}
	if _, ok := rw.(http.CloseNotifier); ok { //nolint:staticcheck
		set |= 2
	}
	if _, ok := rw.(http.Pusher); ok {
		set |= 1
	}
	switch set {
	case 1:
		return struct {
			*writer
			pushes
		}{w, p}
	case 2:
		return struct {
			*writer
			notifies
		}{w, n}
	case 3:
		return struct {
			*writer
			notifies
			pushes
		}{w, n, p}
	case 4:
		return struct {
			*writer
			readsFrom
		}{w, r}
	case 5:
		return struct {
			*writer
			readsFrom
			pushes
		}{w, r, p}
	case 6:
		return struct {
			*writer
			readsFrom
			notifies
		}{w, r, n}
	case 7:
		return struct {
			*writer
			readsFrom
			notifies
			pushes
		}{w, r, n, p}
	case 8:
		return struct {
			*writer
			hijacks
		}{w, h}
	case 9:
		return struct {
			*writer
			hijacks
			pushes
		}{w, h, p}
	case 10:
		return struct {
			*writer
			hijacks
			notifies
		}{w, h, n}
	case 11:
		return struct {
			*writer
			hijacks
			notifies
			pushes
		}{w, h, n, p}
	case 12:
		return struct {
			*writer
			hijacks
			readsFrom
		}{w, h, r}
	case 13:
		return struct {
			*writer
			hijacks
			readsFrom
			pushes
		}{w, h, r, p}
	case 14:
		return struct {
			*writer
			hijacks
			readsFrom
			notifies
		}{w, h, r, n}
	case 15:
		return struct {
			*writer
			hijacks
			readsFrom
			notifies
			pushes
		}{w, h, r, n, p}
	}
	return w
}
