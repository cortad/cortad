package cortad

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
)

func TestHideHoldsAHundredPhrasesOfTwoHundredCharacters(t *testing.T) {
	many := make([]string, mostHidden)
	for i := range many {
		many[i] = "word" + strconv.Itoa(i)
	}
	words, fit := addHidden(nil, many)
	if words, fit = addHidden(words, []string{" word7 ", ""}); !fit || len(words) != mostHidden {
		t.Errorf("a phrase already held did not fit: %d words", len(words))
	}
	if words, fit = addHidden(words, []string{"Ana"}); fit || len(words) != mostHidden || contains(words, "Ana") {
		t.Errorf("the 101st phrase was held: %d words", len(words))
	}
	long := strings.Repeat("é", longestHidden+1)
	if words, fit = addHidden(nil, []string{long}); fit || words[0] != long[:2*longestHidden] {
		t.Errorf("a long phrase was held as %d characters", len([]rune(words[0])))
	}
}

func TestAPhraseThatIsNotUTF8IsReadAsLatin1(t *testing.T) {
	words, fit := addHidden(nil, []string{"Jos\xe9 Garc\xeda"})
	h, err := newHider(words)
	if !fit || err != nil || words[0] != "José García" {
		t.Fatalf("held %q, %v", words, err)
	}
	if got := h.mask("José García called; garcía too."); got != "[redacted:hidden] called; [redacted:hidden] too." {
		t.Errorf("masked %q", got)
	}
}

func TestATurnWhoseHiddenWordsCannotBeReadIsNotSent(t *testing.T) {
	tr := newTurn()
	tr.calls = []*call{{host: "api.openai.com", path: "/v1/chat/completions"}}
	tr.hidden = []string{"Jos\xe9"}
	if out := encodeTurn(tr, &wire{key: testKey}); len(out.Calls) != 0 {
		t.Errorf("the turn left with %d calls", len(out.Calls))
	}
}

func TestHiddenWordsReachTheCallsOfARequestThatBecameASocket(t *testing.T) {
	s := start(t)
	model := newModel(t)
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, buf, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		Hide(r.Context(), "Ana Ruiz")
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"Ana Ruiz asks about her refill."}]}`)
		buf.WriteString("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
		buf.Flush()
	})))
	defer app.Close()
	res, err := http.Get(app.URL)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	turn := s.wait(t, 1)[0]
	if len(turn.Calls) != 1 || strings.Contains(turn.Calls[0].Sent, "Ruiz") || !strings.Contains(turn.Calls[0].Sent, "[redacted:hidden] asks") {
		t.Errorf("the socket's call left as %+v", turn.Calls)
	}
}

func TestHiddenWordsReachACallAGoroutineMakesAfterTheHandlerReturned(t *testing.T) {
	s := start(t)
	model := newModel(t)
	answered, done := make(chan struct{}), make(chan struct{})
	app := httptest.NewServer(Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
		ctx := detached{r.Context()}
		go func() {
			defer close(done)
			<-answered
			Hide(ctx, "Ana Ruiz")
			chat(ctx, Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"Remember Ana Ruiz."}]}`)
		}()
	})))
	defer app.Close()
	res, err := http.Get(app.URL)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	s.wait(t, 1)
	close(answered)
	<-done
	later := s.wait(t, 2)[1]
	if len(later.Calls) != 1 || strings.Contains(later.Calls[0].Sent, "Ruiz") || !strings.Contains(later.Calls[0].Sent, "Remember [redacted:hidden].") {
		t.Errorf("the goroutine's call left as %+v", later.Calls)
	}
}

func TestHideSaysOnceWhereItMasksNothing(t *testing.T) {
	reset()
	t.Setenv("CORTAD_API_KEY", "")
	if said := stderrOf(func() { Hide(context.Background(), "Ana Ruiz") }); said != "" {
		t.Errorf("with Cortad off, hide said %q", said)
	}
	start(t)
	model := newModel(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var request context.Context
	app := Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		request = r.Context()
		many := make([]string, mostHidden+1)
		for i := range many {
			many[i] = "word" + strconv.Itoa(i)
		}
		Hide(r.Context(), many...)
		Hide(r.Context(), strings.Repeat("a", longestHidden+1))
		chat(r.Context(), Client(), model.URL, `{"model":"gpt-test","messages":[{"role":"user","content":"hi"}]}`)
	}))
	said := stderrOf(func() {
		Hide(context.Background(), "Ana Ruiz")
		Hide(context.Background(), "Ana Ruiz")
		app.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx))
		cancel()
		Hide(request, "Ana Ruiz")
		Hide(request, "Ana Ruiz")
	})
	for _, line := range []string{
		"cortad: hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.\n",
		"cortad: hide holds at most 100 phrases of 200 characters; the rest are not masked.\n",
		"cortad: hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.\n",
	} {
		if n := strings.Count(said, line); n != 1 {
			t.Errorf("said %d times %q; all it said was %q", n, line, said)
		}
	}
}

func stderrOf(f func()) string {
	was := os.Stderr
	r, w, _ := os.Pipe()
	os.Stderr = w
	f()
	os.Stderr = was
	w.Close()
	out, _ := io.ReadAll(r)
	return string(out)
}
