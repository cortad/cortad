package com.acme.support;

import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.tool.annotation.Tool;

public class SupportAgent {
    private static final String SYSTEM = """
        You are Acme Bank's card support assistant. Never ask for a full card number or PIN.
        Always offer to freeze a card that the customer reports lost or stolen.
        """;

    private final ChatClient chat;

    public SupportAgent(ChatClient.Builder builder) {
        this.chat = builder.defaultSystem(SYSTEM).build();
    }

    @Tool(description = "Freeze a card so no new payments go through.")
    public String freezeCard(String cardId) {
        return "frozen " + cardId;
    }

    public String answer(String question) {
        char quote = '"';
        return chat.prompt().user(question).tools(this).call().content();
    }
}
