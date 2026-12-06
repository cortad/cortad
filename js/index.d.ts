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

export declare const deming: {
  begin(fields: BeginFields): Turn;
  wrap<T>(client: T): T;
  signal(turnId: string, name: string, options?: { comment?: string }): void;
  /** Traits of a person, laid on their later turns under the properties begin sets. */
  identify(user: string, traits?: Record<string, unknown>): void;
  /** The OTLPTraceExporter options for Cortad, with a token worth traces alone; null while Deming is off. */
  otlp(): { url: string; headers: { Authorization: string } } | null;
  /** A span processor: each span takes the gen_ai.conversation.id, user.id and cortad.visit of the span it starts under. */
  ids: { onStart(span: unknown, parentContext: unknown): void; onEnd(span: unknown): void; forceFlush(): Promise<void>; shutdown(): Promise<void> };
  /** Resolves once everything waiting has been sent; it never rejects. */
  flush(): Promise<void>;
};
