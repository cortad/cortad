package main

import (
	"context"

	"github.com/openai/openai-go"
)

const instructions = `You are a maths tutor for students aged 11 to 14.
Never give the final answer straight away; ask a guiding question first.
Always check the student's working step by step.`

func answer(ctx context.Context, client openai.Client, question string) (string, error) {
	r := 'x'
	_ = r
	resp, err := client.Chat.Completions.New(ctx, openai.ChatCompletionNewParams{
		Model: "gpt-4.1-mini",
		Messages: []openai.ChatCompletionMessageParamUnion{
			openai.SystemMessage(instructions),
			openai.UserMessage(question),
		},
	})
	if err != nil {
		return "", err
	}
	return resp.Choices[0].Message.Content, nil
}
