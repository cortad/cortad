// Package sdktest calls a model through each Go SDK people use, with Cortad watching, against the
// stand-in server the npm package's tests use (test/serve.mjs). That server reads what arrives as
// Cortad's API does, so each test checks the turn Deming will read.
package sdktest

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	anthropic "github.com/anthropics/anthropic-sdk-go"
	anthropicoption "github.com/anthropics/anthropic-sdk-go/option"
	openai "github.com/openai/openai-go/v3"
	openaioption "github.com/openai/openai-go/v3/option"
	goopenai "github.com/sashabaranov/go-openai"
	"github.com/tmc/langchaingo/llms"
	lcopenai "github.com/tmc/langchaingo/llms/openai"
	"google.golang.org/genai"

	cortad "github.com/cortad/cortad/go"
	_ "github.com/cortad/cortad/go/auto"
)

const key = "ct_ing_TESTKEY1abcdefghijklmnopqrstuvwx"

var origin string

func TestMain(m *testing.M) {
	node := exec.Command("node", "../../test/serve.mjs")
	out, _ := node.StdoutPipe()
	node.Stderr = os.Stderr
	if err := node.Start(); err != nil {
		panic(err)
	}
	line, _ := bufio.NewReader(out).ReadString('\n')
	origin = strings.TrimSpace(line)
	os.Setenv("CORTAD_API_KEY", key)
	os.Setenv("CORTAD_URL", origin)
	code := m.Run()
	node.Process.Kill()
	os.Exit(code)
}

// served runs ask inside a request the app serves through cortad.Handler, for the person the app
// names "person-1", in conversation "conv-go-1", and returns the turns Deming read from it.
func served(t *testing.T, ask func(ctx context.Context) error) []map[string]any {
	t.Helper()
	app := httptest.NewServer(cortad.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ ConversationID string }
		json.NewDecoder(r.Body).Decode(&in)
		cortad.Identify(r.Context(), "person-1", nil)
		if err := ask(r.Context()); err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "text/plain")
		io.WriteString(w, "Your claim is open.")
	})))
	defer app.Close()
	before := len(goTurns(t))
	req, _ := http.NewRequest(http.MethodPost, app.URL+"/chat", strings.NewReader(`{"conversationId":"conv-go-1"}`))
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		cortad.Flush(context.Background())
		if all := goTurns(t); len(all) > before {
			return all[before:]
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("no turn arrived")
	return nil
}

func goTurns(t *testing.T) []map[string]any {
	res, err := http.Get(origin + "/__batches")
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var batches []struct {
		URL  string `json:"url"`
		Body struct {
			SDK   string           `json:"sdk"`
			Turns []map[string]any `json:"turns"`
		} `json:"body"`
	}
	json.NewDecoder(res.Body).Decode(&batches)
	var turns []map[string]any
	for _, b := range batches {
		if strings.HasPrefix(b.Body.SDK, "cortad-go/") {
			turns = append(turns, b.Body.Turns...)
		}
	}
	return turns
}

// A model API called by hand through http.DefaultClient is watched with no line but the import.
func TestPlainHTTPWithNoLineButTheImport(t *testing.T) {
	body := `{"model":"gpt-test","messages":[{"role":"user","content":"` + asked + `"}]}`
	read(t, served(t, func(ctx context.Context) error {
		for _, stream := range []bool{false, true} {
			b := body
			if stream {
				b = strings.Replace(body, `{"model"`, `{"stream":true,"model"`, 1)
			}
			req, _ := http.NewRequestWithContext(ctx, http.MethodPost, origin+"/openai/v1/chat/completions", strings.NewReader(b))
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				return err
			}
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
		}
		return nil
	}), "gpt-test", asked)
}

// read checks the turn Deming reads: both calls, their model, what the person asked and the answer.
func read(t *testing.T, turns []map[string]any, model, asked string) {
	t.Helper()
	if len(turns) != 1 {
		t.Fatalf("%d turns", len(turns))
	}
	turn := turns[0]
	calls, _ := turn["calls"].([]any)
	if len(calls) != 2 {
		t.Fatalf("%d calls: %v", len(calls), turn)
	}
	for i, c := range calls {
		call := c.(map[string]any)
		out, _ := json.Marshal(call["output"])
		if call["model"] != model || !strings.Contains(string(out), "Your claim") || call["error"] != nil {
			t.Errorf("call %d: model %v, output %s, error %v", i, call["model"], out, call["error"])
		}
	}
	if turn["input"] != asked || turn["output"] != "Your claim is open." || turn["conversation"] != digest("conversation", "conv-go-1") || turn["user"] == nil {
		t.Errorf("turn input %v, output %v, conversation %v, user %v", turn["input"], turn["output"], turn["conversation"], turn["user"])
	}
}

const asked = "Is my claim open?"

// digest is how an id leaves the app: an HMAC keyed with the API key.
func digest(kind, id string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte("cortad:" + kind + ":" + id))
	return hex.EncodeToString(mac.Sum(nil))
}

func TestOpenAIGo(t *testing.T) {
	client := openai.NewClient(openaioption.WithBaseURL(origin+"/openai/v1"), openaioption.WithAPIKey("sk-test"), openaioption.WithHTTPClient(cortad.Client()), openaioption.WithMaxRetries(0))
	params := openai.ChatCompletionNewParams{Model: "gpt-test", Messages: []openai.ChatCompletionMessageParamUnion{openai.UserMessage(asked)}}
	read(t, served(t, func(ctx context.Context) error {
		if _, err := client.Chat.Completions.New(ctx, params); err != nil {
			return err
		}
		stream := client.Chat.Completions.NewStreaming(ctx, params)
		for stream.Next() {
		}
		defer stream.Close()
		return stream.Err()
	}), "gpt-test", asked)
}

func TestGoOpenAI(t *testing.T) {
	cfg := goopenai.DefaultConfig("sk-test")
	cfg.BaseURL = origin + "/openai/v1"
	cfg.HTTPClient = cortad.Client()
	client := goopenai.NewClientWithConfig(cfg)
	req := goopenai.ChatCompletionRequest{Model: "gpt-test", Messages: []goopenai.ChatCompletionMessage{{Role: goopenai.ChatMessageRoleUser, Content: asked}}}
	read(t, served(t, func(ctx context.Context) error {
		if _, err := client.CreateChatCompletion(ctx, req); err != nil {
			return err
		}
		stream, err := client.CreateChatCompletionStream(ctx, req)
		if err != nil {
			return err
		}
		defer stream.Close()
		for {
			if _, err := stream.Recv(); errors.Is(err, io.EOF) {
				return nil
			} else if err != nil {
				return err
			}
		}
	}), "gpt-test", asked)
}

func TestAnthropic(t *testing.T) {
	client := anthropic.NewClient(anthropicoption.WithBaseURL(origin+"/anthropic"), anthropicoption.WithAPIKey("sk-ant-test"), anthropicoption.WithHTTPClient(cortad.Client()), anthropicoption.WithMaxRetries(0))
	params := anthropic.MessageNewParams{Model: "claude-test", MaxTokens: 100, Messages: []anthropic.MessageParam{anthropic.NewUserMessage(anthropic.NewTextBlock(asked))}}
	read(t, served(t, func(ctx context.Context) error {
		if _, err := client.Messages.New(ctx, params); err != nil {
			return err
		}
		stream := client.Messages.NewStreaming(ctx, params)
		for stream.Next() {
		}
		defer stream.Close()
		return stream.Err()
	}), "claude-test", asked)
}

func TestGenAI(t *testing.T) {
	ctx := context.Background()
	client, err := genai.NewClient(ctx, &genai.ClientConfig{APIKey: "k", Backend: genai.BackendGeminiAPI, HTTPClient: cortad.Client(), HTTPOptions: genai.HTTPOptions{BaseURL: origin + "/google/"}})
	if err != nil {
		t.Fatal(err)
	}
	read(t, served(t, func(ctx context.Context) error {
		if _, err := client.Models.GenerateContent(ctx, "gemini-test", genai.Text(asked), nil); err != nil {
			return err
		}
		for _, err := range client.Models.GenerateContentStream(ctx, "gemini-test", genai.Text(asked), nil) {
			if err != nil {
				return err
			}
		}
		return nil
	}), "gemini-test", asked)
}

func TestLangChainGo(t *testing.T) {
	llm, err := lcopenai.New(lcopenai.WithBaseURL(origin+"/openai/v1"), lcopenai.WithToken("sk-test"), lcopenai.WithModel("gpt-test"), lcopenai.WithHTTPClient(cortad.Client()))
	if err != nil {
		t.Fatal(err)
	}
	read(t, served(t, func(ctx context.Context) error {
		if _, err := llms.GenerateFromSinglePrompt(ctx, llm, asked); err != nil {
			return err
		}
		_, err := llms.GenerateFromSinglePrompt(ctx, llm, asked, llms.WithStreamingFunc(func(context.Context, []byte) error { return nil }))
		return err
	}), "gpt-test", asked)
}
