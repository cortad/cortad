// Package cortad sends the turns of an app's AI to Cortad Deming: each request the app serves that
// calls a model, every model call made while answering it, the other requests made on the way, and
// what the person received. Nothing is kept or sent until CORTAD_API_KEY is set, and nothing the app
// sends or receives is changed.
//
// Model calls are read back on Cortad's server, by the code the cortad npm package reads its own
// with: the bytes that crossed the network leave the app masked, never parsed into an SDK's types.
package cortad

import (
	"context"
	"net/http"
	"sync/atomic"
)

// Version is this package's release.
const Version = "1.0.0"

var started atomic.Bool

// Start watches every request made through http.DefaultClient, which the official OpenAI SDK uses.
// It runs once however often it is called; importing github.com/cortad/cortad/go/auto calls it.
// http.DefaultTransport itself is never replaced: code that type-asserts it keeps working.
func Start() {
	if started.CompareAndSwap(false, true) {
		http.DefaultClient.Transport = Transport(http.DefaultClient.Transport)
	}
}

// Client returns an *http.Client whose requests are watched. A model client that makes its own HTTP
// client (go-openai, the genai and Anthropic SDKs, langchaingo) takes it as its HTTP client.
func Client() *http.Client { return &http.Client{Transport: Transport(nil)} }

// Transport wraps base, or http.DefaultTransport at the time of each request when base is nil, so
// that what goes through it is watched. Wrapping twice watches once.
func Transport(base http.RoundTripper) http.RoundTripper {
	if t, ok := base.(*transport); ok {
		return t
	}
	return &transport{base: base}
}

// Name says who is talking and in which conversation, for a turn whose request does not carry them
// where Cortad looks. Either may be empty. ctx is the request's context, or one made from it.
func Name(ctx context.Context, user, conversation string) {
	t := turnIn(ctx)
	if t == nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if user != "" {
		t.user, t.userSource = user, "app"
	}
	if conversation != "" {
		t.conversation, t.conversationSource = conversation, "app"
	}
}

// Flush sends every finished turn now and returns when they have gone or ctx is done. A server never
// needs it; a program that exits straight after its last turn calls it first.
func Flush(ctx context.Context) error {
	w := wireOn()
	if w == nil {
		return nil
	}
	return w.flush(ctx)
}
