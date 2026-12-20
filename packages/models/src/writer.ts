// The writer's client. Every call Outboard makes to the writer
// goes through `writerClient()`: Outboard's auto-tagging, QA's proofreading
// and the built-in agent. Moving the writer to
// another provider is three edits, all in this package: a row in PROVIDERS
// and the provider's id in ROLES.writer.providers (./index.ts), and an
// adapter in ADAPTERS below. Nothing else in the repository learns its name.
//
// An adapter answers two calls:
//
//   complete  one prompt in, one text reply out.
//   turn      one turn of a tool conversation. The conversation is held in
//             the Messages API's shape: system text blocks, and user and
//             assistant messages of text, image, tool_use and tool_result
//             blocks. That shape is the built-in agent's wire format, so
//             another provider's adapter translates it into that
//             provider's request and its reply back: tool calls become
//             tool_use blocks (with the provider's call id as the block's
//             id), the stop reason one of end_turn, tool_use, max_tokens
//             or refusal. Blocks the adapter doesn't recognise, such as
//             thinking, pass back to it unchanged on the next turn.

import type Anthropic from "@anthropic-ai/sdk";
import { type ModelSetup, type ProviderId, writer } from "./index.js";

/** The wire format's types (Anthropic.MessageParam, .Tool, .Message …), for the code that builds a conversation. */
export type { Anthropic };

/** How much the model thinks before it answers: low for tagging and proofreading, medium for the agent, high for long generation. */
export type Effort = "low" | "medium" | "high";

export interface CompleteRequest {
  system: string;
  user: string;
  /** The most the model may generate, thinking included. */
  maxTokens: number;
  effort: Effort;
  /** A model other than the writer's: an agent's own, or a build's pinned one. */
  model?: string;
}

export interface TurnRequest {
  system: Anthropic.TextBlockParam[];
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  effort: Effort;
  model?: string;
}

export interface WriterClient {
  /** The model a call uses when it names none. */
  model: string;
  complete(request: CompleteRequest): Promise<string>;
  turn(request: TurnRequest): Promise<Anthropic.Message>;
}

/** The writer declined a request on policy grounds; `category` is the provider's reason, when it gives one. */
export class WriterDeclined extends Error {
  constructor(readonly category: string | null) {
    super(`The writer declined this request${category ? ` (${category})` : ""}.`);
    this.name = "WriterDeclined";
  }
}

export interface ClientOptions {
  /** Tests: answer the provider's HTTP calls here. */
  fetch?: typeof fetch;
}

type Adapter = (setup: ModelSetup & { apiKey: string }, options: ClientOptions) => WriterClient;

// Anthropic's Messages API. Current models take no temperature, top_p or
// top_k other than their defaults, and think adaptively on their own;
// `effort` is the one dial. 16,000 tokens keeps a call that doesn't
// stream inside the SDK's time limit, with room for thinking and a reply.
//
// A policy decline reruns on another model inside the same call: the
// server-side fallback, in its "default" form, picks the model Anthropic
// recommends for the decline's category (on Sonnet 5.5 it reruns "cyber"
// and "frontier_llm" declines on Sonnet 5). A decline it doesn't cover
// still comes back as a refusal. Only models with a server-side fallback
// get the parameter; the reply's `fallback` marker blocks are dropped, so
// the conversation stays in the shape the rest of Outboard holds.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const FALLBACK_MODELS = /^claude-(?:sonnet-5-5|opus-5-5|opus-5|fable-5-1|fable-5)(?:-\d{8})?$/;
const fallbackFor = (model: string) => (FALLBACK_MODELS.test(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {});

// A long run's old tool results are cleared on the server: the files it
// read and the pictures it took many turns ago, which it no longer needs
// word for word, so a request of many steps stays inside what the model can
// read and each turn stays quick. Nothing is cleared until the
// conversation passes 100,000 tokens, and then only when at least 30,000
// can go, since a clearing rewrites the cache once. The newest tool
// results always stay. The conversation Outboard holds is unchanged.
const CONTEXT_BETA = "context-management-2025-06-27";
const CLEAR_OLD_RESULTS = {
  edits: [{ type: "clear_tool_uses_20250919" as const, trigger: { type: "input_tokens" as const, value: 100_000 }, keep: { type: "tool_uses" as const, value: 6 }, clear_at_least: { type: "input_tokens" as const, value: 30_000 } }],
};
const withoutMarkers = (res: Anthropic.Beta.BetaMessage): Anthropic.Message => ({ ...res, content: res.content.filter((b) => b.type !== "fallback") }) as unknown as Anthropic.Message;

/** What the server says when the writer's key is set and its provider's SDK isn't installed. */
export const WRITER_SDK_MISSING = "The built-in agent needs Anthropic's SDK: run npm i @anthropic-ai/sdk.";

/** The writer's key is set and its provider's SDK isn't installed. The message is the whole sentence to show. */
export class WriterUnavailable extends Error {
  constructor(cause?: unknown) {
    super(WRITER_SDK_MISSING, cause === undefined ? undefined : { cause });
    this.name = "WriterUnavailable";
  }
}

// The SDK is an optional peer of the published package: a site that never
// uses the writer doesn't install it. It is imported on first use, inside a
// try so that a bundler treats a package it can't find as something to
// leave for the run, and a run without it fails with one sentence.
let loaded: Promise<typeof Anthropic> | null = null;
const loadSdk = (): Promise<typeof Anthropic> =>
  (loaded ??= (async () => {
    try {
      return (await import("@anthropic-ai/sdk")).default;
    } catch (cause) {
      loaded = null;
      throw new WriterUnavailable(cause);
    }
  })());

/** The sentence saying what to install when the writer's key is set and its SDK is missing; null when the writer can be called, or has no key. */
export async function writerMissing(): Promise<string | null> {
  if (writer().apiKey === null) return null;
  return loadSdk().then(
    () => null,
    (error: unknown) => (error instanceof Error ? error.message : WRITER_SDK_MISSING),
  );
}

const anthropic: Adapter = (setup, options) => {
  let sdk: Promise<Anthropic> | null = null;
  const client = () =>
    (sdk ??= loadSdk().then(
      (SDK) => new SDK({ apiKey: setup.apiKey, ...(options.fetch ? { fetch: options.fetch } : {}) }),
      (error: unknown) => {
        sdk = null;
        throw error;
      },
    ));
  return {
    model: setup.model,
    async complete({ system, user, maxTokens, effort, model }) {
      const m = model ?? setup.model;
      const res = await (await client()).beta.messages.create({
        model: m,
        max_tokens: maxTokens,
        output_config: { effort },
        system,
        messages: [{ role: "user", content: user }],
        ...fallbackFor(m),
      });
      if (res.stop_reason === "refusal") throw new WriterDeclined(res.stop_details?.category ?? null);
      return res.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("");
    },
    async turn({ system, messages, tools, effort, model }) {
      const m = model ?? setup.model;
      // The conversation only ever grows at its end, so one automatic
      // breakpoint caches all of it, turn after turn.
      const res = await (await client()).beta.messages.create({
        model: m,
        max_tokens: 16_000,
        output_config: { effort },
        cache_control: { type: "ephemeral" },
        system,
        messages: messages as Anthropic.Beta.BetaMessageParam[],
        tools,
        context_management: CLEAR_OLD_RESULTS,
        betas: [CONTEXT_BETA, ...(fallbackFor(m).betas ?? [])],
        ...(fallbackFor(m).fallbacks ? { fallbacks: fallbackFor(m).fallbacks } : {}),
      });
      return withoutMarkers(res);
    },
  };
};

const ADAPTERS: Partial<Record<ProviderId, Adapter>> = { anthropic };

/** The writer, ready to call; null when its key isn't set (every feature then works without it). */
export function writerClient(options: ClientOptions = {}): WriterClient | null {
  const setup = writer();
  if (setup.apiKey === null) return null;
  const adapter = ADAPTERS[setup.provider];
  if (!adapter) throw new Error(`The writer's provider “${setup.provider}” has no adapter in @nocodesupplyco/outboard-models.`);
  return adapter({ ...setup, apiKey: setup.apiKey }, options);
}
