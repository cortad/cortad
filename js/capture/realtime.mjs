import { json } from "./read.mjs";

// A realtime socket's events, read on the flush into the model call its latest answer was: the
// session's instructions and tools, the conversation so far (typed or spoken, as transcribed), the
// answer and its tool calls, and the tokens. Earlier answers on the socket are the history.

const text = (parts) => (Array.isArray(parts) ? parts.map((p) => p?.text ?? p?.transcript ?? "").join("") : typeof parts === "string" ? parts : "");

export function readRealtime(call) {
  const read = call.api === "realtime.gemini" ? gemini : openai;
  const { model, instructions, tools, history, answer } = read(call.events.map((e) => ({ out: e.out, e: json(e.data) })).filter((x) => x.e));
  if (!answer) return null;
  const messages = [...(instructions ? [{ role: "system", content: instructions }] : []), ...history];
  return {
    api: "openai.chat",
    params: { model: model ?? call.model, messages, ...(tools?.length ? { tools } : {}) },
    result: { model: model ?? call.model, choices: [{ message: { role: "assistant", content: answer.text, ...(answer.calls.length ? { tool_calls: answer.calls } : {}) }, finish_reason: answer.finish }], usage: answer.usage },
  };
}

function openai(events) {
  let model, instructions, tools;
  const history = [];
  let answer = null;
  for (const { out, e } of events) {
    if (out && e.type === "session.update") {
      const s = e.session ?? {};
      model = s.model ?? model;
      instructions = s.instructions ?? instructions;
      tools = s.tools ?? tools;
    }
    else if (!out && (e.type === "session.created" || e.type === "session.updated")) { model ??= e.session?.model; instructions ??= e.session?.instructions; tools ??= e.session?.tools; }
    else if (out && e.type === "conversation.item.create") {
      const item = e.item ?? {};
      if (item.type === "function_call_output") history.push({ role: "tool", tool_call_id: item.call_id, content: item.output });
      else if (item.type === "message" || item.role) history.push({ role: item.role ?? "user", content: text(item.content) });
    } else if (!out && e.type === "conversation.item.input_audio_transcription.completed") history.push({ role: "user", content: e.transcript ?? "" });
    else if (!out && e.type === "response.done") {
      const output = e.response?.output ?? [];
      answer = {
        text: output.filter((o) => o.type === "message").map((o) => text(o.content)).join(""),
        calls: output.filter((o) => o.type === "function_call").map((o) => ({ id: o.call_id, type: "function", function: { name: o.name, arguments: o.arguments } })),
        finish: e.response?.status,
        usage: { prompt_tokens: e.response?.usage?.input_tokens, completion_tokens: e.response?.usage?.output_tokens },
      };
      history.push(asMessage(answer));
    }
  }
  return settled(model, instructions, tools, history, answer);
}

function gemini(events) {
  let model, instructions, tools;
  const history = [];
  let answer = null;
  let current = { text: "", calls: [], usage: {} };
  for (const { out, e } of events) {
    // Gemini Live takes its own JSON in camelCase or snake_case (Python's google-genai sends the latter).
    const setup = e.setup;
    const content = e.clientContent ?? e.client_content;
    const tool = e.toolResponse ?? e.tool_response;
    if (out && setup) { model = setup.model; instructions = text((setup.systemInstruction ?? setup.system_instruction)?.parts); tools = setup.tools; }
    else if (out && content) for (const t of content.turns ?? []) history.push({ role: t.role === "model" ? "assistant" : "user", content: text(t.parts) });
    else if (out && tool) for (const r of tool.functionResponses ?? tool.function_responses ?? []) history.push({ role: "tool", tool_call_id: r.id ?? r.name, content: JSON.stringify(r.response) });
    else if (!out && e.toolCall) for (const f of e.toolCall.functionCalls ?? []) current.calls.push({ id: f.id ?? f.name, type: "function", function: { name: f.name, arguments: JSON.stringify(f.args ?? {}) } });
    // Usage can come after the turn it counts: it belongs to the answer still being written, else the last one.
    else if (!out && e.usageMetadata) (current.text || current.calls.length || !answer ? current : answer).usage = { prompt_tokens: e.usageMetadata.promptTokenCount, completion_tokens: e.usageMetadata.responseTokenCount ?? e.usageMetadata.candidatesTokenCount };
    if (!out && e.serverContent) {
      const s = e.serverContent;
      if (s.inputTranscription?.text) history.push({ role: "user", content: s.inputTranscription.text });
      current.text += text(s.modelTurn?.parts) + (s.outputTranscription?.text ?? "");
      if (s.turnComplete) {
        answer = { ...current, finish: "turn_complete" };
        history.push(asMessage(answer));
        current = { text: "", calls: [], usage: {} };
      }
    }
  }
  return settled(model, instructions, tools, history, answer);
}

// Each answer joins the history as it finishes, in order; the latest is the call's own output.
function settled(model, instructions, tools, history, answer) {
  if (answer) history.pop();
  return { model, instructions, tools, history, answer };
}

const asMessage = (a) => ({ role: "assistant", content: a.text, ...(a.calls.length ? { tool_calls: a.calls } : {}) });
