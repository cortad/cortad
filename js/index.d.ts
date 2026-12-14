export interface Turn {
  /** Pass to deming.signal when the person reacts to this answer. */
  readonly id: string;
  /** The answer as the person received it, or the Error that ended the turn. */
  end(output?: unknown): void;
}

export interface BeginFields {
  user?: string;
  conversation?: string;
  input?: unknown;
  properties?: Record<string, unknown>;
  /** Another replay tool's id for the person's session. */
  replay?: string;
  /** The Cortad page tag's visit: the request's x-cortad-visit header. */
  visit?: string;
}

export interface TurnContext {
  user?: string;
  conversation?: string;
  properties?: Record<string, unknown>;
  /** Another replay tool's id for the person's session. */
  replay?: string;
  /** The Cortad page tag's visit; when not given, read from the x-cortad-visit header, a Content-Language entry x-cortad- and its 32 hex digits in four groups of 8 (the app's other hosts, read only when Sec-Fetch-Site is same-origin or same-site), or the cortad_visit cookie. */
  visit?: string;
}

export declare const deming: {
  begin(fields: BeginFields): Turn;
  /** With import "cortad/register" every model call is already captured; wrap then returns the client as it is. */
  wrap<T>(client: T): T;
  /** The person and conversation of the request being answered, where the request alone does not show them. */
  context(fields: TurnContext): void;
  /** A turn around work no incoming request starts, such as a queue job or a socket message. */
  run<T>(fn: () => T, fields?: TurnContext): T;
  /** A fetch-style handler (Cloudflare Workers, Bun.serve, Deno.serve, edge functions) with a turn around each request. */
  handler<T>(handler: T): T;
  /** An AWS Lambda handler with a turn around each invocation, sent before it returns. */
  lambda<T>(handler: T): T;
  signal(turnId: string, name: string, options?: { comment?: string }): void;
  /** Names the person of the request being answered, and lays their traits on their turns. No user leaves the turn anonymous. The id leaves the app only as an HMAC digest keyed with the API key. Traits are masked as conversations are, so emails, phone numbers, card numbers and keys in them never leave; masking cannot tell a name, so pass plan, role or country rather than names. */
  identify(user: string | null | undefined, traits?: Record<string, unknown>): void;
  /** Masks these words anywhere in the current request's turn, at most 100 phrases of 200 characters each. Outside a request it does nothing and warns once; mask the text yourself before the call. */
  hide(...phrases: Array<string | string[]>): void;
  /** The OTLPTraceExporter options for Cortad, with a token worth traces alone; null while Deming is off. */
  otlp(): { url: string; headers: { Authorization: string } } | null;
  /** A span processor: each span takes the gen_ai.conversation.id, user.id and cortad.visit of the span it starts under. */
  ids: { onStart(span: unknown, parentContext: unknown): void; onEnd(span: unknown): void; forceFlush(): Promise<void>; shutdown(): Promise<void> };
  /** Resolves once everything waiting has been sent; it never rejects. */
  flush(): Promise<void>;
};
