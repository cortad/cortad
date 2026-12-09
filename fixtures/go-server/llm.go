package main

import (
	"context"
	"net/http"

	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
)

var client = openai.NewClient(option.WithAPIKey("sk-test"))

func chat(w http.ResponseWriter, r *http.Request) {
	reply, _ := client.Chat.Completions.New(context.Background(), openai.ChatCompletionNewParams{
		Model:    "gpt-4o-mini",
		Messages: []openai.ChatCompletionMessageParamUnion{openai.SystemMessage("You answer questions about insurance claims."), openai.UserMessage(r.FormValue("q"))},
	})
	w.Write([]byte(reply.Choices[0].Message.Content))
}
