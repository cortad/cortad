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
const Version = "1.1.0"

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

// Identify names the person the current turn answers, where the request does not carry them as
// Cortad reads it, and lays traits (plain values such as plan, role or country) on that person's
// turns from here on. ctx is the request's context, or one made from it.
func Identify(ctx context.Context, user string, traits map[string]any) {
	if user == "" {
		return
	}
	if len(traits) > 0 {
		keepTraits(user, traits)
	}
	if t := turnIn(ctx); t != nil {
		t.mu.Lock()
		t.user, t.userSource = user, "app"
		t.mu.Unlock()
	}
}

// Conversation names the conversation the current turn belongs to, where the request does not.
func Conversation(ctx context.Context, id string) {
	if t := turnIn(ctx); t != nil && id != "" {
		t.mu.Lock()
		t.conversation, t.conversationSource = id, "app"
		t.mu.Unlock()
	}
}

// Hide masks these words anywhere in the current request's turn, at most 100 phrases of 200 characters
// each. Outside a request it does nothing and warns once; mask the text yourself before the call.
//
// The request is the one ctx comes from, and every model call made with its context is covered, a call
// from a goroutine after the handler returned too. Each phrase, and each of its words of two characters
// or more, is masked in any case as [redacted:hidden], with or without CORTAD_MASK. A word a streamed
// answer splits across two events is not found. The words stay in this process and are never sent.
func Hide(ctx context.Context, phrases ...string) {
	if !on() {
		return
	}
	t := turnIn(ctx)
	if t == nil {
		warn("hide outside", "hide was called outside a request, so these words are not masked. Mask the text yourself before the model call.")
		return
	}
	r := t.request()
	r.mu.Lock()
	ended := r.queued && ctx.Err() != nil
	words, fit := addHidden(r.hidden, phrases)
	r.hidden = words
	r.mu.Unlock()
	if ended {
		warn("hide late", "hide was called after the request's turn ended, so these words are not masked. Call it before the request ends.")
	}
	if !fit {
		warn("hide limits", "hide holds at most 100 phrases of 200 characters; the rest are not masked.")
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
