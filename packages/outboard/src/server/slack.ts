// Outboard from Slack. Mention the site's Slack app in a channel
// and it does what a mention of the agent in Outboard's chat does: the same
// agent, its role and skills, works the request as the person who asked
// (by their email in users.json, with their role), commits on a release,
// and answers in the Slack thread with the release's preview. The
// conversation stays in Slack: Outboard keeps nothing of it, and finds the
// thread's release again from the metadata on its own replies. Only the
// release, its commits and its proposed change land in the repository, so
// anyone opening Outboard sees the release with everything else.
//
// Web-standard and dependency-free: Slack's Web API over fetch, its request
// signature checked with Web Crypto. Off unless SLACK_BOT_TOKEN and
// SLACK_SIGNING_SECRET are set.

import type { AgentReplyState } from "./threads.js";

/** The Slack app Outboard answers as. */
export interface SlackConfig {
  /** The bot's token (`xoxb-…`). */
  token: string;
  /** The app's signing secret: every event Slack sends is checked with it. */
  signingSecret: string;
  /** Slack's Web API (tests point it elsewhere). */
  api?: string;
  /** How it is called. Default: global fetch. */
  fetch?: typeof fetch;
}

/** SLACK_BOT_TOKEN and SLACK_SIGNING_SECRET, when both are set. */
export function slackFromEnv(): SlackConfig | null {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  const signingSecret = process.env.SLACK_SIGNING_SECRET?.trim();
  return token && signingSecret ? { token, signingSecret } : null;
}

/** How old a signed request may be: Slack's own five minutes. */
const MAX_AGE_S = 5 * 60;

const enc = new TextEncoder();
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Whether a request carries Slack's signature for `body`, made in the last five minutes. */
export async function verifySlack(headers: Headers, body: string, secret: string, now = Date.now()): Promise<boolean> {
  const ts = headers.get("x-slack-request-timestamp") ?? "";
  const sig = headers.get("x-slack-signature") ?? "";
  if (!/^\d{1,12}$/.test(ts) || !/^v0=[0-9a-f]{64}$/.test(sig)) return false;
  if (Math.abs(now / 1000 - Number(ts)) > MAX_AGE_S) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = `v0=${hex(await crypto.subtle.sign("HMAC", key, enc.encode(`v0:${ts}:${body}`)))}`;
  // Compared in constant time.
  let diff = want.length ^ sig.length;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i % sig.length);
  return diff === 0;
}

/** One mention of the app: what a run is handed. */
export interface SlackAsk {
  channel: string;
  /** The mention's own message. */
  ts: string;
  /** The Slack thread it is in: its parent's ts, or its own when it starts one. */
  thread: string;
  user: string;
  text: string;
}

const SLACK_ID = /^[A-Z0-9]{2,30}$/;
const SLACK_TS = /^\d{1,12}\.\d{1,8}$/;

/** The ask in an event Slack sent, or null: an `app_mention` from a person. */
export function askOf(payload: unknown): SlackAsk | null {
  const event = (payload as { event?: Record<string, unknown> } | null)?.event;
  if (!event || event.type !== "app_mention" || event.bot_id || event.subtype) return null;
  const { channel, ts, user, text } = event;
  const thread = typeof event.thread_ts === "string" ? event.thread_ts : ts;
  if (typeof channel !== "string" || !SLACK_ID.test(channel) || typeof user !== "string" || !SLACK_ID.test(user)) return null;
  if (typeof ts !== "string" || !SLACK_TS.test(ts) || typeof thread !== "string" || !SLACK_TS.test(thread) || typeof text !== "string") return null;
  return { channel, ts, thread, user, text: text.slice(0, 8000) };
}

/** A check of the shape a job carries across a queue. */
export function isAsk(value: unknown): value is SlackAsk {
  const v = value as Partial<SlackAsk> | null;
  return !!v && typeof v.channel === "string" && SLACK_ID.test(v.channel) && typeof v.user === "string" && SLACK_ID.test(v.user) && typeof v.ts === "string" && SLACK_TS.test(v.ts) && typeof v.thread === "string" && SLACK_TS.test(v.thread) && typeof v.text === "string";
}

/** A Slack person, as `users.info` answers. */
export interface SlackUser {
  id: string;
  name: string;
  email: string | null;
  /** A bot, a deactivated account, or a guest: never someone Outboard takes a request from. */
  outside: boolean;
}

/** A message of the thread, as `conversations.replies` answers. */
export interface SlackMessage {
  ts: string;
  user?: string;
  botId?: string;
  text: string;
  /** Outboard's own metadata on its replies. */
  release?: string;
  agent?: string;
}

/** What Outboard puts on each of its replies: the thread's release and the agent that answered. */
export const METADATA_EVENT = "outboard_release";

/** The few Web API methods Outboard uses. */
export class SlackApi {
  private readonly api: string;
  private readonly doFetch: typeof fetch;
  constructor(private readonly config: SlackConfig) {
    this.api = (config.api ?? "https://slack.com/api").replace(/\/+$/, "");
    this.doFetch = config.fetch ?? ((input, init) => fetch(input, init));
  }

  private async call<T>(method: string, args: Record<string, unknown>, read = false): Promise<T> {
    const headers = { Authorization: `Bearer ${this.config.token}` };
    const res = read
      ? await this.doFetch(`${this.api}/${method}?${new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]))}`, { headers, signal: AbortSignal.timeout(10_000) })
      : await this.doFetch(`${this.api}/${method}`, { method: "POST", headers: { ...headers, "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(args), signal: AbortSignal.timeout(10_000) });
    const data = (await res.json().catch(() => null)) as ({ ok?: boolean; error?: string } & T) | null;
    if (!res.ok || !data?.ok) throw new Error(`Slack’s ${method} answered ${data?.error ?? res.status}`);
    return data;
  }

  /** The app's own bot user. */
  async botUser(): Promise<string | null> {
    const data = await this.call<{ user_id?: string }>("auth.test", {});
    return typeof data.user_id === "string" ? data.user_id : null;
  }

  async user(id: string): Promise<SlackUser> {
    const data = await this.call<{ user?: Record<string, unknown> }>("users.info", { user: id }, true);
    const u = data.user ?? {};
    const profile = (u.profile ?? {}) as Record<string, unknown>;
    const email = typeof profile.email === "string" && profile.email.includes("@") ? profile.email.toLowerCase() : null;
    const name = [profile.display_name, profile.real_name, u.name].find((n): n is string => typeof n === "string" && n.trim() !== "") ?? id;
    return { id, name, email, outside: !!(u.is_bot || u.deleted || u.is_restricted || u.is_ultra_restricted || u.is_app_user) };
  }

  /** The thread's messages, oldest first, with Outboard's metadata. */
  async replies(channel: string, thread: string, limit = 50): Promise<SlackMessage[]> {
    const data = await this.call<{ messages?: Record<string, unknown>[] }>("conversations.replies", { channel, ts: thread, limit, include_all_metadata: true }, true);
    return (data.messages ?? []).map((m) => {
      const meta = m.metadata as { event_type?: unknown; event_payload?: Record<string, unknown> } | undefined;
      const ours = meta?.event_type === METADATA_EVENT ? meta.event_payload ?? {} : {};
      return {
        ts: String(m.ts ?? ""),
        ...(typeof m.user === "string" ? { user: m.user } : {}),
        ...(typeof m.bot_id === "string" ? { botId: m.bot_id } : {}),
        text: typeof m.text === "string" ? m.text : "",
        ...(typeof ours.release === "string" && ours.release ? { release: ours.release } : {}),
        ...(typeof ours.agent === "string" && ours.agent ? { agent: ours.agent } : {}),
      };
    });
  }

  /** Post in the thread, as the agent's name; answers the message's ts. */
  async post(channel: string, thread: string, text: string, as: { name: string }, metadata: { release: string; agent: string }): Promise<string> {
    const data = await this.call<{ ts?: string }>("chat.postMessage", { channel, thread_ts: thread, text, username: as.name, unfurl_links: false, unfurl_media: false, metadata: { event_type: METADATA_EVENT, event_payload: metadata } });
    return String(data.ts ?? "");
  }

  async update(channel: string, ts: string, text: string, metadata: { release: string; agent: string }): Promise<void> {
    await this.call("chat.update", { channel, ts, text, metadata: { event_type: METADATA_EVENT, event_payload: metadata } });
  }

  /** A reaction on the ask while the agent works: a quiet sign it was heard. */
  async react(channel: string, ts: string, name: string, on: boolean): Promise<void> {
    await this.call(on ? "reactions.add" : "reactions.remove", { channel, timestamp: ts, name });
  }
}

/** Slack's text as Outboard writes it: mentions as handles, links as Markdown, the app's own mention gone. */
export function fromSlack(text: string, handles: ReadonlyMap<string, string>, bot: string | null): string {
  return text
    .replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id: string) => (id === bot ? "" : `@${handles.get(id) ?? id}`))
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, "#$1")
    .replace(/<!(here|channel|everyone)>/g, "@$1")
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, "[$2]($1)")
    .replace(/<(https?:\/\/[^>]+)>/g, "$1")
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** An agent's Markdown as Slack's mrkdwn: bold, links, headings and bullets. */
export function toMrkdwn(md: string): string {
  return md
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "<$2|$1>")
    .replace(/\*\*([^*\n]+)\*\*/g, "*$1*")
    .replace(/__([^_\n]+)__/g, "*$1*")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .replace(/^(\s*)[-*]\s+/gm, "$1• ");
}

/** A release's name from the request that starts it: its first words. */
export function releaseName(request: string): string {
  const line = request.replace(/@[a-z0-9-]+/gi, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\s+/g, " ").trim();
  if (!line) return "Request from Slack";
  const words = line.split(" ");
  let name = "";
  for (const w of words) {
    if ((name + " " + w).trim().length > 48) break;
    name = `${name} ${w}`.trim();
  }
  name = (name || line.slice(0, 48)).replace(/[.,;:!?]+$/, "");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The footer every reply in a thread with a release carries. */
export function releaseFooter(release: { name: string }, preview: { url: string | null; state: "ready" | "building" | "none" }, open: string | null): string {
  const parts = [`Draft: *${release.name.replace(/[<>&*]/g, "")}*`];
  if (preview.url && preview.state === "ready") parts.push(`<${preview.url}|Preview>`);
  else if (preview.state === "building") parts.push("Preview building…");
  if (open) parts.push(`<${open}|Open in Outboard>`);
  return parts.join(" · ");
}

/** A question's choices, as Slack can't show buttons from a bot's plain post. */
export function optionsText(options: string[] | undefined): string {
  return options?.length ? `\n${options.map((o) => `• ${o}`).join("\n")}` : "";
}

export type { AgentReplyState };
