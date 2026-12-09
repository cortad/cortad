package cortad

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
)

type transport struct{ base http.RoundTripper }

var outboundOff atomic.Bool

// RoundTrip sends req through the wrapped transport exactly once, as it was given, and watches it on
// the way: a model call's bytes, or another request's method, host, path, status and timing while
// a turn is open. Of the headers, only the response's content type and encoding are read.
func (t *transport) RoundTrip(req *http.Request) (*http.Response, error) {
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	w := watchOf(req)
	if w == nil {
		return base.RoundTrip(req)
	}
	resp, err := base.RoundTrip(w.req)
	return w.seen(req, resp, err), err
}

type watch struct {
	req   *http.Request
	turn  *turn
	call  *call
	start time.Time
}

func watchOf(req *http.Request) (out *watch) {
	if outboundOff.Load() || req == nil || req.URL == nil || !on() {
		return nil
	}
	defer guard(&outboundOff, "outbound requests")
	model := req.Method == http.MethodPost && isModel(req.URL.Path, req.URL.Host)
	t := turnFor(req.Context(), model)
	if t == nil {
		return nil
	}
	if !model {
		return &watch{req: req, turn: t, start: time.Now()}
	}
	c := &call{host: req.URL.Host, path: req.URL.EscapedPath(), start: time.Now()}
	r := req
	if req.GetBody != nil {
		if body, err := req.GetBody(); err == nil && body != nil {
			c.sent.readFrom(body, mostCall, req.ContentLength)
			body.Close()
		}
	} else if req.Body != nil && req.Body != http.NoBody {
		r = req.WithContext(req.Context())
		r.Body = &sentTap{ReadCloser: req.Body, c: c}
	}
	if !t.begin(c) {
		c.sent.take()
		return nil
	}
	return &watch{req: r, turn: t, call: c}
}

func (w *watch) seen(orig *http.Request, resp *http.Response, err error) (out *http.Response) {
	out = resp
	defer guard(&outboundOff, "outbound requests")
	now := time.Now()
	if w.call == nil {
		s := step{Kind: "http", Method: orig.Method, Host: orig.URL.Host, Path: orig.URL.EscapedPath(), Start: ms(w.start), End: ms(now)}
		if resp != nil {
			s.Status = resp.StatusCode
		}
		w.turn.addStep(s)
		return resp
	}
	c := w.call
	if err != nil || resp == nil {
		c.mu.Lock()
		c.failure = &problem{Name: "Error", Message: errText(err)}
		c.mu.Unlock()
		w.finish()
		return resp
	}
	if resp.Request == w.req && w.req != orig {
		resp.Request = orig
	}
	c.mu.Lock()
	c.status, c.typ, c.enc = resp.StatusCode, resp.Header.Get("Content-Type"), resp.Header.Get("Content-Encoding")
	c.mu.Unlock()
	if resp.Body == nil || resp.Body == http.NoBody {
		w.finish()
		return resp
	}
	resp.Body = &tap{ReadCloser: resp.Body, w: w}
	return resp
}

func (w *watch) got(p []byte, err error) {
	defer guard(&outboundOff, "outbound requests")
	c := w.call
	c.mu.Lock()
	if len(p) > 0 && c.first.IsZero() {
		c.first = time.Now()
	}
	if !c.taken {
		c.got.add(p, mostCall)
	}
	c.mu.Unlock()
	if err != nil {
		if !errors.Is(err, io.EOF) {
			c.mu.Lock()
			c.failure = &problem{Name: "AbortError", Message: errText(err)}
			c.mu.Unlock()
		}
		w.finish()
	}
}

// closed is the app closing the body. An SDK stops reading at its stream's last event and a JSON
// decoder at the value's end, so a body closed before EOF was cut short only when what came holds no
// end of its own.
func (w *watch) closed() {
	defer guard(&outboundOff, "outbound requests")
	c := w.call
	c.mu.Lock()
	if !c.done && c.failure == nil && c.status < 400 && !complete(c.got.b, c.typ) {
		c.failure = &problem{Name: "AbortError", Message: "the response was closed before its end"}
	}
	c.mu.Unlock()
	w.finish()
}

var ends = [][]byte{[]byte("[DONE]"), []byte("message_stop"), []byte("response.completed"), []byte("response.incomplete"), []byte("response.failed"), []byte(`"finishReason"`), []byte(`"finish_reason":"`), []byte(`"done":true`), []byte("stream-end"), []byte("message-end")}

func complete(got []byte, typ string) bool {
	if strings.Contains(typ, "json") && !strings.Contains(typ, "ndjson") && json.Valid(got) {
		return true
	}
	tail := got
	if len(tail) > 2048 {
		tail = tail[len(tail)-2048:]
	}
	for _, e := range ends {
		if bytes.Contains(tail, e) {
			return true
		}
	}
	return false
}

func (w *watch) finish() {
	c := w.call
	c.mu.Lock()
	if c.done {
		c.mu.Unlock()
		return
	}
	c.done = true
	c.end = time.Now()
	c.mu.Unlock()
	w.turn.callEnded()
}

func errText(err error) string {
	if err == nil {
		return "no response"
	}
	return err.Error()
}

type sentTap struct {
	io.ReadCloser
	c *call
}

func (s *sentTap) Read(p []byte) (int, error) {
	n, err := s.ReadCloser.Read(p)
	if n > 0 {
		s.c.keepSent(p[:n])
	}
	return n, err
}

type tap struct {
	io.ReadCloser
	w *watch
}

func (t *tap) Read(p []byte) (int, error) {
	n, err := t.ReadCloser.Read(p)
	t.w.got(p[:n], err)
	return n, err
}

func (t *tap) Close() error {
	err := t.ReadCloser.Close()
	t.w.closed()
	return err
}
