package cortad

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// The cost Cortad adds to the app, measured against a transport and handler that do nothing, so
// what is left is Cortad's own work. CI holds each to its budget (TestOverheadBudgets).

type canned struct{ body string }

func (c canned) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Body != nil {
		io.Copy(io.Discard, r.Body)
		r.Body.Close()
	}
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(strings.NewReader(c.body)), Request: r}, nil
}

const answer = `{"id":"c1","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}]}`
const question = `{"model":"gpt-test","messages":[{"role":"system","content":"You answer claims."},{"role":"user","content":"Is my claim open?"}]}`

func benchOn(b *testing.B) {
	reset()
	b.Setenv("CORTAD_API_KEY", testKey)
	b.Setenv("CORTAD_URL", "http://127.0.0.1:9")
	if !on() {
		b.Fatal("off")
	}
	b.Cleanup(reset)
}

func roundTrip(b *testing.B, rt http.RoundTripper, ctx context.Context, method, url, body string) {
	var r io.Reader
	if body != "" {
		r = strings.NewReader(body)
	}
	req, _ := http.NewRequestWithContext(ctx, method, url, r)
	res, err := rt.RoundTrip(req)
	if err != nil {
		b.Fatal(err)
	}
	io.Copy(io.Discard, res.Body)
	res.Body.Close()
}

// An incoming request that calls no model, served through Handler.
func BenchmarkRequestWithoutModel(b *testing.B) {
	benchOn(b)
	h := Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	w := httptest.NewRecorder()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		h.ServeHTTP(w, req)
	}
}

func BenchmarkRequestWithoutModelBare(b *testing.B) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	w := httptest.NewRecorder()
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		h.ServeHTTP(w, req)
	}
}

// An outbound request that is not a model call, made outside any request.
func BenchmarkOutboundOutsideTurn(b *testing.B) {
	benchOn(b)
	rt := Transport(canned{`{}`})
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		roundTrip(b, rt, context.Background(), http.MethodGet, "https://search.local/q", "")
	}
}

func BenchmarkOutboundBare(b *testing.B) {
	rt := canned{`{}`}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		roundTrip(b, rt, context.Background(), http.MethodGet, "https://search.local/q", "")
	}
}

// An outbound request that is not a model call, made while a turn is open: kept as a step.
func BenchmarkOutboundStepInTurn(b *testing.B) {
	benchOn(b)
	rt := Transport(canned{`{}`})
	t := newTurn()
	ctx := context.WithValue(context.Background(), turnKey{}, t)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		if i%mostSteps == 0 {
			t.mu.Lock()
			t.steps = t.steps[:0]
			t.mu.Unlock()
		}
		roundTrip(b, rt, ctx, http.MethodGet, "https://search.local/q", "")
	}
}

// A model call: its request and response kept, on the app's path; reading them is the flush's.
func BenchmarkModelCall(b *testing.B) {
	benchOn(b)
	rt := Transport(canned{answer})
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		t := newTurn()
		ctx := context.WithValue(context.Background(), turnKey{}, t)
		roundTrip(b, rt, ctx, http.MethodPost, "https://api.openai.com/v1/chat/completions", question)
		t.release()
	}
}

func BenchmarkModelCallBare(b *testing.B) {
	rt := canned{answer}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		roundTrip(b, rt, context.Background(), http.MethodPost, "https://api.openai.com/v1/chat/completions", question)
	}
}

// Naming the person of a turn, with one trait, as an app does after sign-in; thirty thousand people in
// turn, so the people held are full and turning over, the costliest case.
func BenchmarkIdentify(b *testing.B) {
	benchOn(b)
	ctx := context.WithValue(context.Background(), turnKey{}, newTurn())
	traits := map[string]any{"plan": "pro"}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		Identify(ctx, people[i%len(people)], traits)
	}
}

// The same loop without the call.
func BenchmarkIdentifyBare(b *testing.B) {
	ctx := context.WithValue(context.Background(), turnKey{}, newTurn())
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		_, _ = ctx, people[i%len(people)]
	}
}

var people = func() []string {
	ids := make([]string, 30_000)
	for i := range ids {
		ids[i] = "member-" + strconv.Itoa(i)
	}
	return ids
}()
