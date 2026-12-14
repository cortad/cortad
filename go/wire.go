package cortad

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// idle is how long a finished turn waits for others to go with it.
var idle = time.Second

// The way out of the app: finished turns wait in a bounded queue and a goroutine of Cortad's own
// masks, encodes, gzips, signs and posts them in batches. No request waits for it, and a refusal or
// an outage costs the app nothing but the turns dropped.

const (
	batchTurns = 50
	batchBytes = 8 << 20
	mostQueued = 10_000

	sendTimeout  = 10 * time.Second
	attempts     = 5
	mostBackoff  = time.Minute
	mostInflated = 16 << 20
	wireVersion  = "1"
)

type wire struct {
	endpoint, key, release, userHeader string
	health                             bool
	client                             *http.Client

	mu      sync.Mutex
	queue   []*turn
	dropped int
	wake    chan struct{}
	idleNow chan struct{}
	once    sync.Once
	busy    bool
}

func newWire(endpoint, key, release, userHeader string, health bool) *wire {
	return &wire{
		endpoint: endpoint, key: key, release: release, userHeader: userHeader, health: health,
		client: &http.Client{Timeout: sendTimeout, Transport: plainTransport{}},
		wake:   make(chan struct{}, 1),
	}
}

// plainTransport is the app's transport at the time of each send, never Cortad's own watch of it.
type plainTransport struct{}

func (plainTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return http.DefaultTransport.RoundTrip(r)
}

func (w *wire) push(t *turn) {
	w.mu.Lock()
	w.queue = append(w.queue, t)
	for len(w.queue) > mostQueued {
		w.queue[0].release()
		w.queue = w.queue[1:]
		w.dropped++
	}
	w.mu.Unlock()
	w.once.Do(func() { go w.run() })
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *wire) run() {
	backoff := time.Duration(0)
	failures := 0
	for range w.wake {
		wait := idle
		if backoff > wait {
			wait = backoff
		}
		time.Sleep(wait)
		for {
			batch := w.next()
			if batch == nil {
				break
			}
			switch w.post(batch) {
			case "sent":
				failures, backoff = 0, 0
				continue
			case "retry":
				if failures++; failures < attempts {
					w.mu.Lock()
					w.queue = append(batch, w.queue...)
					w.mu.Unlock()
					backoff = time.Duration(1<<failures) * time.Second
					if backoff > mostBackoff {
						backoff = mostBackoff
					}
					w.signal()
					goto wait
				}
			}
			w.mu.Lock()
			w.dropped += len(batch)
			w.mu.Unlock()
			for _, t := range batch {
				t.release()
			}
			failures = 0
		}
	wait:
		w.mu.Lock()
		if len(w.queue) == 0 && w.idleNow != nil {
			close(w.idleNow)
			w.idleNow = nil
		}
		w.mu.Unlock()
	}
}

func (w *wire) signal() {
	select {
	case w.wake <- struct{}{}:
	default:
	}
}

func (w *wire) next() []*turn {
	w.mu.Lock()
	defer w.mu.Unlock()
	n := len(w.queue)
	if n > batchTurns {
		n = batchTurns
	}
	if n == 0 {
		return nil
	}
	batch := append([]*turn(nil), w.queue[:n]...)
	w.queue = w.queue[n:]
	return batch
}

func (w *wire) flush(ctx context.Context) error {
	w.mu.Lock()
	if len(w.queue) == 0 {
		w.mu.Unlock()
		return nil
	}
	if w.idleNow == nil {
		w.idleNow = make(chan struct{})
	}
	done := w.idleNow
	w.mu.Unlock()
	w.once.Do(func() { go w.run() })
	w.signal()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// post sends one batch: "sent", "retry" or "drop". The turns are encoded once, here, off every
// request; a batch that grows past the inflated limit is split by sending what fits first.
func (w *wire) post(batch []*turn) string {
	raws := make([]json.RawMessage, 0, len(batch))
	size := 0
	for i, t := range batch {
		if !t.sealed {
			t.sealed = true
			if out := encodeTurn(t, w); len(out.Calls) > 0 {
				t.encoded, _ = json.Marshal(out)
			}
		}
		b := t.encoded
		if b == nil {
			continue
		}
		if size+len(b) > batchBytes && len(raws) > 0 {
			w.mu.Lock()
			w.queue = append(append([]*turn(nil), batch[i:]...), w.queue...)
			w.mu.Unlock()
			w.signal()
			break
		}
		size += len(b)
		raws = append(raws, b)
	}
	if len(raws) == 0 {
		return "sent"
	}
	w.mu.Lock()
	dropped := w.dropped
	w.mu.Unlock()
	payload, _ := json.Marshal(map[string]any{"sdk": "cortad-go/" + Version, "release": nullable(w.release), "dropped": dropped, "turns": []any{}, "signals": []any{}, "raw": raws})
	if len(payload) > mostInflated {
		return "drop"
	}
	var zipped bytes.Buffer
	z := gzip.NewWriter(&zipped)
	_, _ = z.Write(payload)
	_ = z.Close()
	req, err := http.NewRequest(http.MethodPost, w.endpoint, bytes.NewReader(zipped.Bytes()))
	if err != nil {
		return "drop"
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Content-Encoding", "gzip")
	for k, v := range signed(w.key, zipped.Bytes()) {
		req.Header.Set(k, v)
	}
	resp, err := w.client.Do(req)
	if err != nil {
		return "retry"
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	resp.Body.Close()
	switch {
	case resp.StatusCode < 300:
		w.mu.Lock()
		w.dropped -= dropped
		w.mu.Unlock()
		return "sent"
	case resp.StatusCode == 401 || resp.StatusCode == 403:
		refuse("the API key was refused, so Deming is off until the app restarts with a valid CORTAD_API_KEY.")
		current.Store(nil)
		return "drop"
	case resp.StatusCode == 429 || resp.StatusCode >= 500:
		return "retry"
	}
	return "drop"
}

// signed is what the key gives each request: its id, a time, a nonce used once and an HMAC over
// them and the body, keyed with the key's SHA-256, which is all Cortad stores. The key never leaves.
func signed(key string, body []byte) map[string]string {
	digest := sha256.Sum256([]byte(key))
	mac := hmac.New(sha256.New, []byte(hex.EncodeToString(digest[:])))
	var n [16]byte
	_, _ = rand.Read(n[:])
	nonce := hex.EncodeToString(n[:])
	ts := strconv.FormatInt(time.Now().UnixMilli(), 10)
	sum := sha256.Sum256(body)
	mac.Write([]byte("v" + wireVersion + "." + ts + "." + nonce + "." + hex.EncodeToString(sum[:])))
	return map[string]string{
		"X-Cortad-Key":       key[:len(keyPrefix)+8],
		"X-Cortad-Timestamp": ts,
		"X-Cortad-Nonce":     nonce,
		"X-Cortad-Signature": "v" + wireVersion + "=" + hex.EncodeToString(mac.Sum(nil)),
	}
}

// idDigest is what a person's or a conversation's id leaves the app as: an HMAC keyed with the API key,
// of which Cortad keeps only the SHA-256, so no one there can test a guessed id (an email, a phone
// number) against it.
func idDigest(key, kind, id string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("cortad:" + kind + ":" + id))
	return hex.EncodeToString(mac.Sum(nil))
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

type rawCall struct {
	Host   string   `json:"host"`
	Path   string   `json:"path"`
	Status int      `json:"status"`
	Type   string   `json:"type,omitempty"`
	Sent   string   `json:"sent"`
	Got    string   `json:"got"`
	Start  int64    `json:"start"`
	First  int64    `json:"first,omitempty"`
	End    int64    `json:"end,omitempty"`
	Error  *problem `json:"error,omitempty"`
}

type delivered struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type rawTurn struct {
	ID                 string     `json:"id"`
	Conversation       string     `json:"conversation,omitempty"`
	ConversationSource string     `json:"conversation_source,omitempty"`
	User               string     `json:"user,omitempty"`
	UserSource         string     `json:"user_source,omitempty"`
	Start              int64      `json:"start"`
	End                int64      `json:"end,omitempty"`
	Status             int        `json:"status,omitempty"`
	Aborted            bool       `json:"aborted,omitempty"`
	Error              *problem   `json:"error,omitempty"`
	Visit              string     `json:"visit,omitempty"`
	Release            string     `json:"release,omitempty"`
	Properties         any        `json:"properties,omitempty"`
	Mask               string     `json:"mask,omitempty"`
	Delivered          *delivered `json:"delivered,omitempty"`
	Calls              []rawCall  `json:"calls"`
	Steps              []step     `json:"steps,omitempty"`
}

// encodeTurn reads a finished turn into what crosses the wire: the request's ids read, bodies decoded
// and masked, paths masked, the person and the conversation as the digests every Cortad runtime makes
// of them. A call whose body no model API reads goes as a step, its body never leaving. With health
// on, the turn says so, and Cortad's server masks it again with the same list.
func encodeTurn(t *turn, w *wire) rawTurn {
	t.mu.Lock()
	if t.id == "" {
		t.id = uuid()
	}
	t.inferred(w.userHeader)
	hidden, err := newHider(t.hiddenLocked())
	if err != nil {
		t.mu.Unlock()
		t.release()
		warn("hide unreadable", "a word passed to hide could not be read, so a turn was not sent.")
		return rawTurn{}
	}
	clean := newCleaner(w.health, hidden)
	out := rawTurn{
		ID: t.id, ConversationSource: t.conversationSource, UserSource: t.userSource,
		Start: ms(t.start), End: ms(t.end), Status: t.status, Aborted: t.aborted, Error: t.failure, Visit: t.visit,
		Calls: []rawCall{},
	}
	if w.health {
		out.Mask = "health"
	}
	for _, s := range t.steps {
		s.Path = clean.words(s.Path)
		out.Steps = append(out.Steps, s)
	}
	if t.user != "" {
		out.User = idDigest(w.key, "user", t.user)
		if p := traitsFor(t.user); p != nil {
			out.Properties = masked(p, "", "", clean)
		}
	} else {
		out.UserSource = ""
	}
	if t.conversation != "" {
		out.Conversation = idDigest(w.key, "conversation", t.conversation)
	} else {
		out.ConversationSource = ""
	}
	if text := t.delivered.take(); len(text) > 0 {
		out.Delivered = &delivered{Type: t.deliveredType, Text: maskBody(text, t.deliveredType, clean)}
	}
	t.body.take()
	calls := t.calls
	t.mu.Unlock()
	out.Release = w.release
	for _, c := range calls {
		c.mu.Lock()
		c.taken = true
		sent, got := c.sent.take(), c.got.take()
		rc := rawCall{Host: c.host, Path: clean.words(c.path), Status: c.status, Type: c.typ, Start: ms(c.start), First: ms(c.first), End: ms(c.end), Error: c.failure}
		enc := c.enc
		c.mu.Unlock()
		if len(sent) > 0 && !modelBody(c.path, sent) {
			out.Steps = append(out.Steps, step{Kind: "http", Method: http.MethodPost, Host: rc.Host, Path: rc.Path, Status: rc.Status, Start: rc.Start, End: rc.End})
			continue
		}
		rc.Sent = maskBody(text(sent), "application/json", clean)
		rc.Got = maskBody(text(decoded(got, enc)), rc.Type, clean)
		out.Calls = append(out.Calls, rc)
	}
	return out
}

func text(b []byte) []byte {
	if utf8.Valid(b) {
		return b
	}
	return bytes.ToValidUTF8(b, []byte("�"))
}

// decoded is a body the app received compressed, decompressed within the limit; one in an encoding
// the standard library cannot read goes as nothing.
func decoded(b []byte, encoding string) []byte {
	var r io.Reader
	switch strings.ToLower(strings.TrimSpace(encoding)) {
	case "", "identity":
		return b
	case "gzip", "x-gzip":
		z, err := gzip.NewReader(bytes.NewReader(b))
		if err != nil {
			return nil
		}
		r = z
	case "deflate":
		if z, err := zlib.NewReader(bytes.NewReader(b)); err == nil {
			r = z
		} else {
			r = flate.NewReader(bytes.NewReader(b))
		}
	default:
		return nil
	}
	out, _ := io.ReadAll(io.LimitReader(r, mostInflated))
	return out
}
