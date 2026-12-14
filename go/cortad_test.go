package cortad

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const testKey = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx"

// sink stands in for Cortad: it checks each delivery's signature as the API does and keeps the
// raw turns it carried.
type sink struct {
	*httptest.Server
	mu     sync.Mutex
	turns  []rawTurn
	status int
	posts  int
}

func newSink(t *testing.T) *sink {
	s := &sink{status: http.StatusAccepted}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/api/v1/turns" || !validSignature(r, body) {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		z, err := gzip.NewReader(bytes.NewReader(body))
		if err != nil {
			t.Errorf("the delivery was not gzipped: %v", err)
			return
		}
		plain, _ := io.ReadAll(z)
		var payload struct {
			SDK string    `json:"sdk"`
			Raw []rawTurn `json:"raw"`
		}
		if err := json.Unmarshal(plain, &payload); err != nil {
			t.Errorf("unreadable delivery: %v", err)
		}
		if !strings.HasPrefix(payload.SDK, "cortad-go/") {
			t.Errorf("sdk = %q", payload.SDK)
		}
		s.mu.Lock()
		s.posts++
		s.turns = append(s.turns, payload.Raw...)
		status := s.status
		s.mu.Unlock()
		w.WriteHeader(status)
	}))
	t.Cleanup(s.Close)
	return s
}

func validSignature(r *http.Request, body []byte) bool {
	digest := sha256.Sum256([]byte(testKey))
	mac := hmac.New(sha256.New, []byte(hex.EncodeToString(digest[:])))
	sum := sha256.Sum256(body)
	mac.Write([]byte("v1." + r.Header.Get("X-Cortad-Timestamp") + "." + r.Header.Get("X-Cortad-Nonce") + "." + hex.EncodeToString(sum[:])))
	return r.Header.Get("X-Cortad-Key") == testKey[:15] && r.Header.Get("X-Cortad-Signature") == "v1="+hex.EncodeToString(mac.Sum(nil))
}

// wait returns the turns once n have arrived.
func (s *sink) wait(t *testing.T, n int) []rawTurn {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		_ = Flush(context.Background())
		s.mu.Lock()
		got := append([]rawTurn(nil), s.turns...)
		s.mu.Unlock()
		if len(got) >= n {
			return got
		}
		time.Sleep(10 * time.Millisecond)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	t.Fatalf("%d turns arrived, wanted %d", len(s.turns), n)
	return nil
}

// model stands in for a provider: OpenAI's chat, whole or streamed, with a tool call when tools are
// offered and none has answered yet; and a search the app calls on the way.
func newModel(t *testing.T) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/search" {
			w.Write([]byte(`{"hits":1}`))
			return
		}
		var body struct {
			Stream   bool             `json:"stream"`
			Tools    []any            `json:"tools"`
			Messages []map[string]any `json:"messages"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		wantsTool := len(body.Tools) > 0
		for _, m := range body.Messages {
			if m["role"] == "tool" {
				wantsTool = false
			}
		}
		if !body.Stream {
			w.Header().Set("Content-Type", "application/json")
			if wantsTool {
				fmt.Fprint(w, `{"id":"c1","object":"chat.completion","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":null,"tool_calls":[{"id":"call_1","type":"function","function":{"name":"lookup_policy","arguments":"{\"id\":\"P-7\"}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":12,"completion_tokens":5}}`)
				return
			}
			fmt.Fprint(w, `{"id":"c1","object":"chat.completion","model":"gpt-test","choices":[{"index":0,"message":{"role":"assistant","content":"Your claim is open."},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":5}}`)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		for _, part := range []string{"Your claim ", "is open."} {
			fmt.Fprintf(w, "data: {\"id\":\"c1\",\"model\":\"gpt-test\",\"choices\":[{\"index\":0,\"delta\":{\"content\":%q}}]}\n\n", part)
			w.(http.Flusher).Flush()
		}
		if r.URL.Query().Get("cut") == "" {
			fmt.Fprint(w, "data: {\"id\":\"c1\",\"model\":\"gpt-test\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
		}
	}))
	t.Cleanup(s.Close)
	return s
}

func start(t *testing.T) *sink {
	t.Helper()
	reset()
	s := newSink(t)
	t.Setenv("CORTAD_API_KEY", testKey)
	t.Setenv("CORTAD_URL", s.URL)
	t.Cleanup(reset)
	return s
}

func chat(ctx context.Context, client *http.Client, url, body string) (string, error) {
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, url+"/v1/chat/completions", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	return string(b), err
}

func TestPathsAreDecidedAsNodeDecidesThem(t *testing.T) {
	raw, err := os.ReadFile("../test/fixtures/paths.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Method, Path, Host string
		API                *string
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		got := c.Method == http.MethodPost && isModel(c.Path, c.Host)
		if got != (c.API != nil) {
			t.Errorf("%s %s%s: model call %v, Node says %v", c.Method, c.Host, c.Path, got, c.API != nil)
		}
	}
}

func TestWithoutAKeyNothingIsKeptOrSent(t *testing.T) {
	reset()
	t.Setenv("CORTAD_API_KEY", "")
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		out, err := chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
		if err != nil {
			t.Error(err)
		}
		io.WriteString(w, out)
	})))
	defer app.Close()
	res, err := http.Get(app.URL)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if !strings.Contains(string(b), "Your claim is open.") || current.Load() != nil || held.Load() != 0 {
		t.Fatalf("answer %q, wire %v, held %d", b, current.Load(), held.Load())
	}
}

func TestAHandledRequestIsOneTurnWithWhoAskedAndWhatTheyReceived(t *testing.T) {
	s := start(t)
	t.Setenv("CORTAD_USER_HEADER", "X-User-Id")
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ Message string }
		_ = json.NewDecoder(r.Body).Decode(&in)
		search, _ := http.NewRequestWithContext(r.Context(), http.MethodGet, model.URL+"/search?q=claim", nil)
		if res, err := Client().Do(search); err == nil {
			res.Body.Close()
		}
		out, err := chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"system","content":"You answer claims."},{"role":"user","content":"`+in.Message+`"}]}`)
		if err != nil {
			t.Error(err)
		}
		var answer struct {
			Choices []struct{ Message struct{ Content string } }
		}
		_ = json.Unmarshal([]byte(out), &answer)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		io.WriteString(w, answer.Choices[0].Message.Content)
	})))
	defer app.Close()

	req, _ := http.NewRequest(http.MethodPost, app.URL+"/api/ask", strings.NewReader(`{"conversationId":"conv-12345","message":"Is my claim open? Write to ana@example.com"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-User-Id", "user-7")
	req.AddCookie(&http.Cookie{Name: "cortad_visit", Value: "0f0e0d0c-aaaa.w1.p1"})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(b) != "Your claim is open." {
		t.Fatalf("the app answered %q", b)
	}

	turn := s.wait(t, 1)[0]
	switch {
	case turn.User != idDigest(testKey, "user", "user-7") || turn.UserSource != "header":
		t.Errorf("user %q from %q", turn.User, turn.UserSource)
	case turn.Conversation != idDigest(testKey, "conversation", "conv-12345") || turn.ConversationSource != "request":
		t.Errorf("conversation %q from %q", turn.Conversation, turn.ConversationSource)
	case turn.Visit != "0f0e0d0c-aaaa" || turn.Status != 200 || turn.Aborted || turn.Error != nil:
		t.Errorf("visit %q status %d aborted %v error %v", turn.Visit, turn.Status, turn.Aborted, turn.Error)
	case turn.Delivered == nil || turn.Delivered.Text != "Your claim is open." || !strings.HasPrefix(turn.Delivered.Type, "text/plain"):
		t.Errorf("delivered %+v", turn.Delivered)
	case len(turn.Steps) != 1 || turn.Steps[0].Path != "/search" || turn.Steps[0].Method != "GET" || turn.Steps[0].Status != 200:
		t.Errorf("steps %+v", turn.Steps)
	case len(turn.Calls) != 1:
		t.Fatalf("calls %+v", turn.Calls)
	}
	c := turn.Calls[0]
	if c.Path != "/v1/chat/completions" || c.Status != 200 || !strings.HasPrefix(c.Type, "application/json") || c.Start == 0 || c.End < c.Start {
		t.Errorf("call %+v", c)
	}
	if !strings.Contains(c.Sent, "[redacted:email]") || strings.Contains(c.Sent, "ana@example.com") || !strings.Contains(c.Sent, `"role":"system"`) {
		t.Errorf("sent %s", c.Sent)
	}
	if !strings.Contains(c.Got, `"content":"Your claim is open."`) || !strings.Contains(c.Got, `"id":"c1"`) {
		t.Errorf("got %s", c.Got)
	}
}

func TestNothingAClientSendsNamesAPersonUnlessTheAppNamesItsHeader(t *testing.T) {
	s := start(t)
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
	})))
	defer app.Close()
	claims := base64.RawURLEncoding.EncodeToString([]byte(`{"sub":"token-user"}`))
	req, _ := http.NewRequest(http.MethodPost, app.URL, strings.NewReader(`{"userId":"body-user","user":"named-user","conversationId":"conv-12345"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-User-Id", "header-user")
	req.Header.Set("Authorization", "Bearer eyJhbGciOiJIUzI1NiJ9."+claims+".c2lnbmF0dXJl")
	req.AddCookie(&http.Cookie{Name: "connect.sid", Value: "s%3Asession-of-someone"})
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	turn := s.wait(t, 1)[0]
	if turn.User != "" || turn.UserSource != "" || turn.Conversation != idDigest(testKey, "conversation", "conv-12345") {
		t.Errorf("user %q from %q, conversation %q", turn.User, turn.UserSource, turn.Conversation)
	}
}

func TestTheUserHeaderSentTwiceNamesNoOne(t *testing.T) {
	s := start(t)
	t.Setenv("CORTAD_USER_HEADER", "X-User-Id")
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
	})))
	defer app.Close()
	req, _ := http.NewRequest(http.MethodGet, app.URL+"/chat?conversationId=conv-12345", nil)
	req.Header.Add("X-User-Id", "client-user")
	req.Header.Add("X-User-Id", "gateway-user")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	turn := s.wait(t, 1)[0]
	if turn.User != "" || turn.UserSource != "" || turn.Conversation != idDigest(testKey, "conversation", "conv-12345") {
		t.Errorf("user %q from %q, conversation %q", turn.User, turn.UserSource, turn.Conversation)
	}
}

func TestAGoroutineTheHandlerLeftCanWriteItsHeadersWhileTheTurnIsEncoded(t *testing.T) {
	s := start(t)
	t.Setenv("CORTAD_USER_HEADER", "X-User-Id")
	model := newModel(t)
	answered, stop := make(chan struct{}), make(chan struct{})
	var left sync.WaitGroup
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
		left.Add(1)
		go func() {
			defer left.Done()
			<-answered
			for {
				select {
				case <-stop:
					return
				default:
					r.Header.Set("X-Later", "1")
				}
			}
		}()
	})))
	defer app.Close()
	req, _ := http.NewRequest(http.MethodGet, app.URL+"/chat?conversationId=conv-12345", nil)
	req.Header.Set("X-User-Id", "user-7")
	req.Header.Set("X-Cortad-Visit", "0f0e0d0c-aaaa")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	close(answered)
	turn := s.wait(t, 1)[0]
	close(stop)
	left.Wait()
	if turn.User != idDigest(testKey, "user", "user-7") || turn.Conversation != idDigest(testKey, "conversation", "conv-12345") || turn.Visit != "0f0e0d0c-aaaa" {
		t.Errorf("user %q, conversation %q, visit %q", turn.User, turn.Conversation, turn.Visit)
	}
}

func TestACallTheAppMakesAfterAnsweringIsStillThatPersonsTurn(t *testing.T) {
	s := start(t)
	model := newModel(t)
	done := make(chan struct{})
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		Identify(r.Context(), "member-42", nil)
		ctx := detached{r.Context()}
		go func() {
			defer close(done)
			<-time.After(20 * time.Millisecond)
			chat(ctx, Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"summarise"}]}`)
			chat(ctx, Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"remember"}]}`)
		}()
		w.WriteHeader(http.StatusAccepted)
	})))
	defer app.Close()
	res, err := http.Get(app.URL + "/chats/conv-12345")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	<-done
	turns := s.wait(t, 2)
	for _, turn := range turns {
		if turn.User != idDigest(testKey, "user", "member-42") || turn.UserSource != "app" || turn.Conversation != idDigest(testKey, "conversation", "conv-12345") || len(turn.Calls) != 1 {
			t.Errorf("turn %+v", turn)
		}
	}
	if turns[0].Status != http.StatusAccepted {
		t.Errorf("the request's own turn has status %d", turns[0].Status)
	}
}

// detached is a request's context that outlives it, as context.WithoutCancel makes one from Go 1.21.
type detached struct{ context.Context }

func (detached) Deadline() (time.Time, bool) { return time.Time{}, false }
func (detached) Done() <-chan struct{}       { return nil }
func (detached) Err() error                  { return nil }

func TestIdsLeaveAsTheDigestsEveryRuntimeMakes(t *testing.T) {
	raw, err := os.ReadFile("../test/fixtures/ids.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Key string
		IDs []struct{ Kind, ID, Digest string }
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, c := range fixture.IDs {
		if got := idDigest(fixture.Key, c.Kind, c.ID); got != c.Digest {
			t.Errorf("%s %q leaves as %s, want %s", c.Kind, c.ID, got, c.Digest)
		}
	}
}

func TestDefaultClientCallsWithTheRequestContextAreOneTurnWithoutHandler(t *testing.T) {
	s := start(t)
	Start()
	model := newModel(t)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		first := `{"model":"gpt-test","tools":[{"type":"function","function":{"name":"lookup_policy"}}],"messages":[{"role":"user","content":"Is P-7 open?"}]}`
		if _, err := chat(r.Context(), http.DefaultClient, model.URL, first); err != nil {
			t.Error(err)
		}
		second := `{"model":"gpt-test","stream":true,"tools":[{"type":"function","function":{"name":"lookup_policy"}}],"messages":[{"role":"user","content":"Is P-7 open?"},{"role":"assistant","tool_calls":[{"id":"call_1","type":"function","function":{"name":"lookup_policy","arguments":"{\"id\":\"P-7\"}"}}]},{"role":"tool","tool_call_id":"call_1","content":"open"}]}`
		out, err := chat(r.Context(), http.DefaultClient, model.URL, second)
		if err != nil || !strings.Contains(out, "[DONE]") {
			t.Errorf("stream %q %v", out, err)
		}
		io.WriteString(w, "ok")
	}))
	defer app.Close()
	for i := 0; i < 2; i++ {
		res, err := http.Get(app.URL)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
	}
	turns := s.wait(t, 2)
	for _, turn := range turns {
		if len(turn.Calls) != 2 {
			t.Fatalf("a request's calls were split: %d", len(turn.Calls))
		}
		streamed := turn.Calls[1]
		if !strings.Contains(streamed.Type, "event-stream") || streamed.First == 0 || streamed.Error != nil || !strings.Contains(streamed.Got, "[DONE]") {
			t.Errorf("streamed call %+v", streamed)
		}
	}
	if turns[0].ID == turns[1].ID {
		t.Error("two requests shared a turn")
	}
}

// A framework context passed as the context, as gin's is: its Request is the request served.
type frameworkContext struct{ Request *http.Request }

func (frameworkContext) Deadline() (time.Time, bool) { return time.Time{}, false }
func (frameworkContext) Done() <-chan struct{}       { return nil }
func (frameworkContext) Err() error                  { return nil }
func (frameworkContext) Value(any) any               { return nil }

func TestAFrameworkContextJoinsTheRequestItHolds(t *testing.T) {
	s := start(t)
	model := newModel(t)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`
		chat(r.Context(), Client(), model.URL, body)
		chat(&frameworkContext{Request: r}, Client(), model.URL, body)
	}))
	defer app.Close()
	res, err := http.Get(app.URL)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if turns := s.wait(t, 1); len(turns) != 1 || len(turns[0].Calls) != 2 {
		t.Fatalf("turns %d", len(turns))
	}
}

func TestBodiesAreReadAsNodeReadsThem(t *testing.T) {
	raw, err := os.ReadFile("../test/fixtures/bodies.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Path, Body string
		Model      bool
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		if got := modelBody(c.Path, []byte(c.Body)); got != c.Model {
			t.Errorf("%s %s: model call %v, Node says %v", c.Path, c.Body, got, c.Model)
		}
	}
}

func TestACallOnAModelsPathThatIsNoModelsIsAStepAndItsBodyStays(t *testing.T) {
	s := start(t)
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		notice, _ := http.NewRequestWithContext(r.Context(), http.MethodPost, model.URL+"/api/v10/channels/1234/messages", strings.NewReader(`{"content":"Your order shipped, Ana."}`))
		if res, err := Client().Do(notice); err == nil {
			res.Body.Close()
		}
		if r.URL.Path == "/ask" {
			chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
		}
	})))
	defer app.Close()
	for _, path := range []string{"/notify", "/ask"} {
		res, err := http.Get(app.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
	}
	turns := s.wait(t, 1)
	time.Sleep(30 * time.Millisecond)
	if len(turns) != 1 || len(turns[0].Calls) != 1 || len(turns[0].Steps) != 1 || turns[0].Steps[0].Path != "/api/v10/channels/1234/messages" {
		t.Fatalf("turns %+v", turns)
	}
	if b, _ := json.Marshal(turns); strings.Contains(string(b), "Ana") {
		t.Errorf("the notice's body left the app: %s", b)
	}
}

func TestPathsLeaveMasked(t *testing.T) {
	tr := newTurn()
	tr.steps = []step{{Kind: "http", Method: http.MethodPost, Host: "api.telegram.org", Path: "/bot123456:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawq/sendMessage"}}
	tr.calls = []*call{{host: "gateway.example.com", path: "/v1/ana@example.com/chat/completions"}}
	out := encodeTurn(tr, &wire{key: testKey})
	if out.Steps[0].Path != "/bot123456:[redacted:token]/sendMessage" || out.Calls[0].Path != "/v1/[redacted:email]/chat/completions" {
		t.Errorf("step %q, call %q", out.Steps[0].Path, out.Calls[0].Path)
	}
}

func TestARetriedTurnSendsWhatItEncodedTheFirstTime(t *testing.T) {
	s := start(t)
	s.status = http.StatusServiceUnavailable
	model := newModel(t)
	if _, err := chat(context.Background(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`); err != nil {
		t.Fatal(err)
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		s.mu.Lock()
		refused := s.posts > 0
		if refused {
			s.status = http.StatusAccepted
		}
		s.mu.Unlock()
		if refused {
			break
		}
	}
	again := s.wait(t, 2)[1]
	if len(again.Calls) != 1 || !strings.Contains(again.Calls[0].Sent, `"content":"hi"`) || !strings.Contains(again.Calls[0].Got, "Your claim is open.") {
		t.Errorf("the retried turn %+v", again)
	}
}

func TestACallOutsideAnyRequestIsATurnOfItsOwn(t *testing.T) {
	s := start(t)
	model := newModel(t)
	if _, err := chat(context.Background(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`); err != nil {
		t.Fatal(err)
	}
	if res, err := Client().Get(model.URL + "/search"); err == nil {
		res.Body.Close()
	}
	turns := s.wait(t, 1)
	time.Sleep(30 * time.Millisecond)
	if len(turns) != 1 || len(turns[0].Calls) != 1 || len(turns[0].Steps) != 0 {
		t.Fatalf("turns %+v", turns)
	}
}

func TestTheBytesThatCrossAreTheAppsOwn(t *testing.T) {
	start(t)
	var received [][]byte
	var mu sync.Mutex
	payload := `data: {"choices":[{"delta":{"content":"aé"}}]}` + "\n\n"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		received = append(received, b)
		mu.Unlock()
		if r.Header.Get("Accept-Encoding") == "gzip" {
			w.Header().Set("Content-Encoding", "gzip")
			z := gzip.NewWriter(w)
			io.WriteString(z, payload)
			z.Close()
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, payload)
	}))
	defer upstream.Close()
	sent := `{"model":"m","stream":true,"messages":[{"role":"user","content":"café ☃"}]}`
	bodies := map[string]func() io.Reader{
		"rewindable": func() io.Reader { return strings.NewReader(sent) },
		"one pass":   func() io.Reader { return io.NopCloser(strings.NewReader(sent)) },
	}
	for name, body := range bodies {
		for _, zipped := range []bool{false, true} {
			req, _ := http.NewRequest(http.MethodPost, upstream.URL+"/v1/chat/completions", body())
			if zipped {
				req.Header.Set("Accept-Encoding", "gzip")
			}
			res, err := Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			got, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if zipped {
				z, _ := gzip.NewReader(bytes.NewReader(got))
				got, _ = io.ReadAll(z)
			}
			if string(got) != payload {
				t.Errorf("%s, gzip %v: the app read %q", name, zipped, got)
			}
			if res.Request != req {
				t.Errorf("%s: the response names another request", name)
			}
		}
	}
	for _, b := range received {
		if string(b) != sent {
			t.Errorf("the provider received %q", b)
		}
	}
}

func TestAStreamClosedEarlyIsCutAndOneClosedAtItsEndIsNot(t *testing.T) {
	s := start(t)
	model := newModel(t)
	for _, cut := range []bool{true, false} {
		u := model.URL + "/v1/chat/completions"
		if cut {
			u += "?cut=1"
		}
		req, _ := http.NewRequest(http.MethodPost, u, strings.NewReader(`{"model":"gpt-test","stream":true,"messages":[]}`))
		res, err := Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		buf := make([]byte, 64)
		res.Body.Read(buf)
		if !cut {
			io.ReadAll(res.Body)
		}
		res.Body.Close()
	}
	turns := s.wait(t, 2)
	if turns[0].Calls[0].Error == nil || turns[0].Calls[0].Error.Name != "AbortError" {
		t.Errorf("the cut stream: %+v", turns[0].Calls[0].Error)
	}
	if turns[1].Calls[0].Error != nil {
		t.Errorf("the whole stream: %+v", turns[1].Calls[0].Error)
	}
}

func TestTheWriterOffersWhatTheServersWriterOffers(t *testing.T) {
	start(t)
	type offers struct{ hijack, flush, notify, readFrom, push bool }
	check := func(w http.ResponseWriter) offers {
		_, h := w.(http.Hijacker)
		_, f := w.(http.Flusher)
		_, n := w.(http.CloseNotifier) //nolint:staticcheck
		_, r := w.(io.ReaderFrom)
		_, p := w.(http.Pusher)
		return offers{h, f, n, r, p}
	}
	for _, h2 := range []bool{false, true} {
		var plain, wrapped offers
		mux := http.NewServeMux()
		mux.HandleFunc("/plain", func(w http.ResponseWriter, r *http.Request) { plain = check(w) })
		mux.Handle("/wrapped", Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { wrapped = check(w) })))
		srv := httptest.NewUnstartedServer(mux)
		srv.EnableHTTP2 = h2
		srv.StartTLS()
		for _, p := range []string{"/plain", "/wrapped"} {
			res, err := srv.Client().Get(srv.URL + p)
			if err != nil {
				t.Fatal(err)
			}
			res.Body.Close()
		}
		srv.Close()
		if plain != wrapped {
			t.Errorf("HTTP/2 %v: the server's writer offers %+v, the wrapped one %+v", h2, plain, wrapped)
		}
	}
}

func TestAPanickingHandlerPanicsAsBeforeAndItsTurnSaysSo(t *testing.T) {
	s := start(t)
	model := newModel(t)
	logs := &lockedBuffer{}
	app := httptest.NewUnstartedServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
		panic("the app's own bug")
	})))
	app.Config.ErrorLog = log.New(logs, "", 0)
	app.Start()
	defer app.Close()
	if _, err := http.Get(app.URL); err == nil {
		t.Fatal("the request should have failed as it does without Cortad")
	}
	turn := s.wait(t, 1)[0]
	if turn.Error == nil || turn.Error.Name != "panic" {
		t.Errorf("error %+v", turn.Error)
	}
	for deadline := time.Now().Add(2 * time.Second); time.Now().Before(deadline) && !strings.Contains(logs.String(), "goroutine"); {
		time.Sleep(10 * time.Millisecond)
	}
	if !strings.Contains(logs.String(), "the app's own bug") || !strings.Contains(logs.String(), "cortad_test.go") {
		t.Errorf("the server's log lost the panic or where it happened: %s", logs.String())
	}
}

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func TestManyRequestsAtOnceAreEachTheirOwnTurn(t *testing.T) {
	s := start(t)
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"`+r.URL.Query().Get("n")+`"}]}`)
	})))
	defer app.Close()
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			if res, err := http.Get(fmt.Sprintf("%s?n=%d", app.URL, i)); err == nil {
				res.Body.Close()
			}
		}(i)
	}
	wg.Wait()
	turns := s.wait(t, 50)
	seen := map[string]bool{}
	for _, turn := range turns {
		if len(turn.Calls) != 1 || seen[turn.ID] {
			t.Fatalf("turn %s with %d calls", turn.ID, len(turn.Calls))
		}
		seen[turn.ID] = true
	}
}

func TestAKeySetAfterStartTurnsDemingOn(t *testing.T) {
	reset()
	t.Cleanup(reset)
	s := newSink(t)
	model := newModel(t)
	t.Setenv("CORTAD_URL", s.URL)
	t.Setenv("CORTAD_API_KEY", "")
	body := `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`
	chat(context.Background(), Client(), model.URL, body)
	os.Setenv("CORTAD_API_KEY", testKey)
	time.Sleep(1100 * time.Millisecond)
	chat(context.Background(), Client(), model.URL, body)
	if turns := s.wait(t, 1); len(turns) != 1 {
		t.Fatalf("turns %d", len(turns))
	}
}

func TestARefusedKeyTurnsDemingOffAndSaysSoOnce(t *testing.T) {
	s := start(t)
	s.status = http.StatusUnauthorized
	model := newModel(t)
	stderr := os.Stderr
	r, w, _ := os.Pipe()
	os.Stderr = w
	for i := 0; i < 3; i++ {
		chat(context.Background(), Client(), model.URL, `{"model":"gpt-test","messages":[]}`)
		time.Sleep(50 * time.Millisecond)
	}
	os.Stderr = stderr
	w.Close()
	said, _ := io.ReadAll(r)
	if strings.Count(string(said), "refused") != 1 || on() {
		t.Fatalf("said %q, on %v", said, on())
	}
}

func TestAKeyThatIsNotCortadsOrAnAddressThatIsNotCortadStaysOff(t *testing.T) {
	for _, env := range [][2]string{{"sk-not-cortad-0123456789", ""}, {testKey, "https://example.com"}} {
		reset()
		t.Setenv("CORTAD_API_KEY", env[0])
		t.Setenv("CORTAD_URL", env[1])
		if on() {
			t.Errorf("on with %q at %q", env[0], env[1])
		}
	}
	reset()
}

func TestMasking(t *testing.T) {
	cases := map[string]string{
		"mail ana@example.com now":            "mail [redacted:email] now",
		"card 4111 1111 1111 1111 ok":         "card [redacted:card] ok",
		"order 1234 5678 9012 3456 ok":        "order 1234 5678 9012 3456 ok",
		"key sk-proj-abcdefghijklmnop1234":    "key [redacted:apikey]",
		"Authorization: Bearer abc.def.ghijk": "Authorization: [redacted:auth]",
		"ssn 123-45-6789":                     "ssn [redacted:ssn]",
		"call 0792004566 or 020 7946 0958":    "call [redacted:phone] or [redacted:phone]",
		"date 01-02-2024, 0.123456789":        "date 01-02-2024, 0.123456789",
		"p=0.0123456789":                      "p=0.0123456789",
		"confidence 0.0123456789":             "confidence 0.0123456789",
		"call 0792004566 now":                 "call [redacted:phone] now",
		"Tel.0792004566":                      "Tel.[redacted:phone]",
		"Tel.020 7946 0958":                   "Tel.[redacted:phone]",
		"05-11-2026 09:15":                    "05-11-2026 09:15",
		"on 01-02-2024 10:30 the call":        "on 01-02-2024 10:30 the call",
		"06-12-34-56-78":                      "[redacted:phone]",
		"090-1234-5678":                       "[redacted:phone]",
		"call 07-92-004566 now":               "call [redacted:phone] now",
		"05-11-2026 0792004566":               "05-11-2026 [redacted:phone]",
		"order 12345 0792004566":              "order 12345 [redacted:phone]",
		"order 12345 123-45-6789":             "order 12345 [redacted:ssn]",
		"ref 123456789 020 7946 0958":         "ref 123456789 [redacted:phone]",
		"on 05-12-2026 07 92 00 45 66":        "on [redacted:phone]",
		"account 1234567890 07 92 00 45 66":   "account 1234567890 [redacted:phone]",
		"05-11-2026 020 7946 0958":            "[redacted:phone]",
		"415-555-0100 1234":                   "[redacted:phone] 1234",
		"0792004566 12345":                    "[redacted:phone] 12345",
		"020 7946 0958 12":                    "[redacted:phone] 12",
		"-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY----- after": "[redacted:key] after",
	}
	for in, want := range cases {
		if got := scrub(in); got != want {
			t.Errorf("scrub(%q) = %q, want %q", in, got, want)
		}
	}
	body := maskJSON([]byte(`{"id":"chatcmpl-0123456789abcdefghijklmnopqrstuv","model":"gpt-4o","seed":4111111111111111,"user":"ana@example.com","messages":[{"role":"user","content":"ana@example.com"}]}`), cleaner{})
	for _, want := range []string{`"id":"chatcmpl-0123456789abcdefghijklmnopqrstuv"`, `"seed":4111111111111111`, `"user":"[redacted:email]"`, `"content":"[redacted:email]"`, `"role":"user"`} {
		if !strings.Contains(body, want) {
			t.Errorf("masked JSON %s lacks %s", body, want)
		}
	}
	body = maskJSON([]byte(`{"id":"chat:ana@example.com","messages":[{"role":"user","name":"ana@example.com","content":"hi"},{"role":"tool","tool_call_id":"call_0123456789abcdefghijklmnopqrstuv","name":"lookup","content":"ok"}]}`), cleaner{})
	for _, want := range []string{`"id":"chat:[redacted:email]"`, `"name":"[redacted:email]"`, `"tool_call_id":"call_0123456789abcdefghijklmnopqrstuv"`, `"name":"lookup"`} {
		if !strings.Contains(body, want) {
			t.Errorf("masked JSON %s lacks %s", body, want)
		}
	}
	image := strings.Repeat("iVBORw0KGgo", 400)
	body = maskJSON([]byte(`{"messages":[{"role":"user","content":[{"type":"image_url","image_url":{"url":"data:image/png;base64,`+image+`"}}]}],"contents":[{"parts":[{"inlineData":{"mimeType":"audio/wav","data":"`+image+`"}}]}],"note":{"data":"`+image+`"}}`), cleaner{})
	if strings.Contains(body, "iVBORw0KGgo") || strings.Count(body, `"[inline 3 KB]"`) != 3 {
		t.Errorf("inline bytes left as %s", body)
	}
	stream := maskBody([]byte("event: delta\ndata: {\"text\":\"ana@example.com\"}\n\ndata: [DONE]\n\n"), "text/event-stream", cleaner{})
	if stream != "event: delta\ndata: {\"text\":\"[redacted:email]\"}\n\ndata: [DONE]\n\n" {
		t.Errorf("masked stream %q", stream)
	}
}

func TestAModelCallOverHTTP2IsKeptWhole(t *testing.T) {
	s := start(t)
	upstream := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.ProtoMajor != 2 {
			t.Errorf("served over %s", r.Proto)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, "data: {\"choices\":[{\"delta\":{\"content\":\"Open.\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n")
	}))
	upstream.EnableHTTP2 = true
	upstream.StartTLS()
	defer upstream.Close()
	client := &http.Client{Transport: Transport(upstream.Client().Transport)}
	out, err := chat(context.Background(), client, upstream.URL, `{"model":"m","stream":true,"messages":[{"role":"user","content":"hi"}]}`)
	if err != nil || !strings.Contains(out, "[DONE]") {
		t.Fatalf("%q %v", out, err)
	}
	c := s.wait(t, 1)[0].Calls[0]
	if !strings.Contains(c.Got, "Open.") || !strings.Contains(c.Sent, `"content":"hi"`) || c.Error != nil {
		t.Errorf("call %+v", c)
	}
}

func TestIdentifyNamesThePersonAndLaysTheirTraits(t *testing.T) {
	s := start(t)
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		Identify(r.Context(), "member-42", map[string]any{"plan": "pro", "email": "ana@example.com"})
		Conversation(r.Context(), "case-7")
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
	})))
	defer app.Close()
	req, _ := http.NewRequest(http.MethodGet, app.URL, nil)
	req.Header.Set("X-User-Id", "someone-else")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	turn := s.wait(t, 1)[0]
	props, _ := turn.Properties.(map[string]any)
	if turn.User != idDigest(testKey, "user", "member-42") || turn.UserSource != "app" || turn.Conversation != idDigest(testKey, "conversation", "case-7") || turn.ConversationSource != "app" {
		t.Errorf("user %q (%s), conversation %q (%s)", turn.User, turn.UserSource, turn.Conversation, turn.ConversationSource)
	}
	if props["plan"] != "pro" || props["email"] != "[redacted:email]" {
		t.Errorf("properties %v", turn.Properties)
	}
}

func TestTraitsKeepThePeopleIdentifiedLastAndMergeEachCall(t *testing.T) {
	keepTraits("first", map[string]any{"plan": "old"})
	keepTraits("first", map[string]any{"seats": 3})
	if got := traitsFor("first"); got["plan"] != "old" || got["seats"] != 3 {
		t.Errorf("merged %v", got)
	}
	for i := 0; i < 25_000; i++ {
		keepTraits("p"+strconv.Itoa(i), map[string]any{"n": i})
	}
	if traitsFor("p24999")["n"] != 24999 || traitsFor("p15000")["n"] != 15000 || traitsFor("first") != nil {
		t.Errorf("held %v, %v, %v", traitsFor("p24999"), traitsFor("p15000"), traitsFor("first"))
	}
}

func TestVisitFromHeaderLanguageOrCookie(t *testing.T) {
	const visit, language = "01937c4e-7b3c-7d4e-9f00-123456789abc", "x-cortad-01937c4e-7b3c7d4e-9f001234-56789abc"
	for _, c := range []struct{ header, language, site, cookie, want string }{
		{header: visit, language: "x-cortad-00000000-00000000-00000000-00000000", site: "same-site", cookie: "1111bbbb.w.p", want: visit},
		{language: "ar, " + language + " ,en", site: "same-site", want: visit},
		{language: language, site: "same-origin", want: visit},
		{language: language, site: "cross-site", cookie: "1111bbbb.w.p", want: "1111bbbb"},
		{language: language, site: "none", want: ""},
		{language: language, cookie: "1111bbbb.w.p", want: "1111bbbb"},
		{language: "x-cortad-" + visit, site: "same-site", want: ""},
		{language: "x-cortad-01937C4E-7B3C7D4E-9F001234-56789ABC", site: "same-site", cookie: visit + ".w1.p1", want: visit},
		{language: language + "-0", site: "same-site", want: ""},
		{language: "en", site: "same-site", want: ""},
	} {
		r, _ := http.NewRequest(http.MethodGet, "/", nil)
		if c.header != "" {
			r.Header.Set("X-Cortad-Visit", c.header)
		}
		if c.language != "" {
			r.Header.Set("Content-Language", c.language)
		}
		if c.site != "" {
			r.Header.Set("Sec-Fetch-Site", c.site)
		}
		if c.cookie != "" {
			r.AddCookie(&http.Cookie{Name: "cortad_visit", Value: c.cookie})
		}
		if got := visitOf(r); got != c.want {
			t.Errorf("%+v: visit %q", c, got)
		}
	}
}
