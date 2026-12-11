// Outboard from Slack: a mention of the site's Slack app asks an
// agent as the Outboard person behind the Slack account, works on a
// release, and answers in the Slack thread with its preview; nothing of
// the conversation is written to the repository.

import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Anthropic } from "@nocodesupplyco/outboard-models/writer";
import type { AgentModel } from "../src/server/agent.js";
import { askOf, fromSlack, releaseName, toMrkdwn, verifySlack } from "../src/server/slack.js";
import { memoryStore, type MemoryStore } from "../src/server/store.js";
import { CONFIG, signIn, testOutboard, USERS } from "./helpers.js";

const PLAIN = fileURLToPath(new URL("../../../fixtures/corpus-plain", import.meta.url));
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");
const SECRET = "slack-signing-secret";
/** The release branches anything committed to. */
const releasesIn = (store: MemoryStore) => [...new Set(store.commits.map((c) => c.branch).filter((b) => b.startsWith("outboard/")))];

type Step = (req: Parameters<AgentModel>[0]) => Anthropic.ContentBlock[];
function scripted(steps: Step[]) {
  const seen: Parameters<AgentModel>[0][] = [];
  let i = 0;
  const model: AgentModel = async (req) => {
    seen.push(structuredClone(req));
    const step = steps[i++];
    const content = step ? step(req) : [{ type: "text", text: "(script over)", citations: null } as Anthropic.TextBlock];
    return { id: `m${i}`, type: "message", role: "assistant", model: req.model, content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
  };
  return { model, seen };
}
let ids = 0;
const use = (name: string, input: Record<string, unknown>): Anthropic.ContentBlock => ({ type: "tool_use", id: `tu${++ids}`, name, input }) as Anthropic.ContentBlock;

async function sign(body: string, ts = Math.floor(Date.now() / 1000), secret = SECRET): Promise<Record<string, string>> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`v0:${ts}:${body}`));
  return { "x-slack-request-timestamp": String(ts), "x-slack-signature": `v0=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}` };
}

/** Slack's Web API, as far as Outboard calls it. */
function fakeSlack(people: Record<string, { email?: string; name?: string; is_restricted?: boolean }>) {
  const calls: { method: string; args: Record<string, unknown> }[] = [];
  const posted: Record<string, unknown>[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = url.pathname.split("/").pop()!;
    const args: Record<string, unknown> = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : Object.fromEntries(url.searchParams);
    calls.push({ method, args });
    const ok = (data: Record<string, unknown>) => new Response(JSON.stringify({ ok: true, ...data }), { headers: { "content-type": "application/json" } });
    switch (method) {
      case "auth.test":
        return ok({ user_id: "UBOT" });
      case "users.info": {
        const p = people[String(args.user)];
        return p ? ok({ user: { id: args.user, name: p.name ?? "someone", is_restricted: !!p.is_restricted, profile: { email: p.email, real_name: p.name } } }) : new Response(JSON.stringify({ ok: false, error: "user_not_found" }));
      }
      case "conversations.replies":
        return ok({ messages: posted.filter((m) => m.thread_ts === args.ts || m.ts === args.ts) });
      case "chat.postMessage": {
        const ts = `1700000${String(posted.length + 100).padStart(3, "0")}.000100`;
        posted.push({ ts, thread_ts: args.thread_ts, bot_id: "B1", text: args.text, metadata: args.metadata });
        return ok({ ts });
      }
      default:
        return ok({});
    }
  }) as typeof globalThis.fetch;
  return { fetch, calls, posted, said: () => calls.filter((c) => c.method === "chat.postMessage").map((c) => c.args) };
}

function setup(model: AgentModel, people: Parameters<typeof fakeSlack>[0]) {
  const repo = mkdtempSync(join(tmpdir(), "outboard-slack-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  const store = memoryStore({
    files: {
      "outboard/users.json": JSON.stringify(USERS),
      "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents: [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin", quickModel: "off" }, { id: "designer", name: "Designer", context: "", skills: [], runtime: "builtin", quickModel: "off" }] }),
      "outboard/content/pages/pricing/content.json": readFileSync(join(repo, "outboard/content/pages/pricing/content.json"), "utf8"),
    },
  });
  const slack = fakeSlack(people);
  const siteFetch = (async () => new Response("<html><title>Pricing</title><body><h1>Plans</h1></body></html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: model, localUrl: "http://site.test", slack: { token: "xoxb-test", signingSecret: SECRET, api: "https://slack.test/api", fetch: slack.fetch } });
  const mention = async (text: string, opts: { user?: string; ts?: string; thread?: string } = {}) => {
    const ts = opts.ts ?? "1700000001.000100";
    const body = JSON.stringify({ type: "event_callback", event: { type: "app_mention", channel: "C1", user: opts.user ?? "U1", text, ts, ...(opts.thread ? { thread_ts: opts.thread } : {}) } });
    const res = await outboard.handle(new Request("http://localhost/outboard/slack/events", { method: "POST", headers: { "content-type": "application/json", ...(await sign(body)) }, body }));
    await outboard.idle();
    return res!;
  };
  return { outboard, store, slack, mention };
}

describe("Slack's signature", () => {
  it("holds only for the secret, the body and the last five minutes", async () => {
    const body = '{"type":"event_callback"}';
    expect(await verifySlack(new Headers(await sign(body)), body, SECRET)).toBe(true);
    expect(await verifySlack(new Headers(await sign(body)), `${body} `, SECRET)).toBe(false);
    expect(await verifySlack(new Headers(await sign(body, undefined, "other")), body, SECRET)).toBe(false);
    expect(await verifySlack(new Headers(await sign(body, Math.floor(Date.now() / 1000) - 600)), body, SECRET)).toBe(false);
    expect(await verifySlack(new Headers({}), body, SECRET)).toBe(false);
  });
});

describe("Slack's words", () => {
  it("reads a mention as Outboard writes, and writes back in mrkdwn", () => {
    expect(fromSlack("<@UBOT> ask <@U2> about <https://x.test/a|the doc> &amp; <https://x.test/b>", new Map([["U2", "ana"]]), "UBOT")).toBe("ask @ana about [the doc](https://x.test/a) & https://x.test/b");
    expect(toMrkdwn("**Done.** See [pricing](https://site.test/pricing)\n- one")).toBe("*Done.* See <https://site.test/pricing|pricing>\n• one");
    expect(releaseName("@claude make the pricing hero say Plans for every team, and tighten the FAQ")).toBe("Make the pricing hero say Plans for every team");
    expect(releaseName("@claude")).toBe("Request from Slack");
  });
  it("takes only a person's mention", () => {
    expect(askOf({ event: { type: "app_mention", channel: "C1", user: "U1", text: "hi", ts: "1.2" } })).toEqual({ channel: "C1", user: "U1", text: "hi", ts: "1.2", thread: "1.2" });
    expect(askOf({ event: { type: "app_mention", channel: "C1", user: "U1", text: "hi", ts: "1.2", bot_id: "B1" } })).toBeNull();
    expect(askOf({ event: { type: "message", channel: "C1", user: "U1", text: "hi", ts: "1.2" } })).toBeNull();
  });
});

describe("the Slack endpoint", () => {
  it("answers Slack's check, and refuses what Slack didn't sign", async () => {
    const { outboard } = setup(scripted([]).model, {});
    const body = JSON.stringify({ type: "url_verification", challenge: "abc" });
    const ok = await outboard.handle(new Request("http://localhost/outboard/slack/events", { method: "POST", headers: { "content-type": "application/json", ...(await sign(body)) }, body }));
    expect(await ok!.json()).toEqual({ challenge: "abc" });
    const forged = await outboard.handle(new Request("http://localhost/outboard/slack/events", { method: "POST", headers: { "content-type": "application/json" }, body }));
    expect(forged!.status).toBe(401);
    const { outboard: off } = testOutboard({ slack: null });
    expect((await off.handle(new Request("http://localhost/outboard/slack/events", { method: "POST", body })))!.status).toBe(404);
  });

  it("works the request as the person who asked, on a release, and keeps the conversation in Slack", async () => {
    const { model, seen } = scripted([
      () => [use("read_file", { path: "outboard/content/pages/pricing/content.json" })],
      (req) => {
        const text = String((req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!.content);
        const title = /"title":\s*"([^"]+)"/.exec(text)![1]!;
        return [use("edit_file", { path: "outboard/content/pages/pricing/content.json", old_text: `"title": "${title}"`, new_text: `"title": "Plans for everyone"`, message: "Pricing title" })];
      },
      () => [use("reply", { body: "**Done.** The pricing title now reads Plans for everyone.", state: "done" })],
    ]);
    const { store, slack, mention } = setup(model, { U1: { email: "Ana@example.com", name: "Ana" } });
    const res = await mention("<@UBOT> change the pricing title to Plans for everyone");
    expect(res.status).toBe(200);
    // The agent read the Slack thread as the asker's own words, by their Outboard handle.
    const first = JSON.stringify(seen[0]!.messages[0]!.content);
    expect(first).toContain("A request from Slack: @ana mentioned you there");
    expect(first).toContain("change the pricing title to Plans for everyone");
    // A release, started by the person who asked; the change committed by the agent.
    const slug = "change-the-pricing-title-to-plans-for-everyone";
    const release = JSON.parse(dec(await store.read(`outboard/${slug}`, `outboard/releases/${slug}.json`)));
    expect(release).toMatchObject({ name: "Change the pricing title to Plans for everyone", createdBy: "ana" });
    const commit = store.commits.find((c) => c.message === "Pricing title (Slack)")!;
    expect(commit.author.name).toBe("Claude");
    // Nothing of the conversation was written: no thread anywhere.
    expect(store.commits.some((c) => c.paths.some((p) => p.startsWith("outboard/threads/")))).toBe(false);
    // The answer, in the Slack thread, as the agent, carrying the release.
    const [said] = slack.said();
    expect(said).toMatchObject({ channel: "C1", thread_ts: "1700000001.000100", username: "Claude", metadata: { event_type: "outboard_release", event_payload: { release: release.slug, agent: "claude" } } });
    expect(said!.text).toContain("*Done.* The pricing title now reads Plans for everyone.");
    expect(said!.text).toContain(`Draft: *${release.name}*`);
    expect(said!.text).toContain(`/outboard/handoff?scope=${release.slug}&path=%2F|Open in Outboard>`);
    expect(slack.calls.filter((c) => c.method.startsWith("reactions.")).map((c) => c.method)).toEqual(["reactions.add", "reactions.remove"]);
  });

  it("goes on in the thread's release, and answers a question without starting one", async () => {
    const { model } = scripted([
      () => [use("write_file", { path: "outboard/content/pages/about.md", content: "# About\n", message: "About page" })],
      () => [use("reply", { body: "Added an About page.", state: "done" })],
      (req) => {
        expect(JSON.stringify(req.messages[0]!.content)).toContain("the release this conversation already has");
        return [use("write_file", { path: "outboard/content/pages/team.md", content: "# Team\n", message: "Team page" })];
      },
      () => [use("reply", { body: "Added a Team page too.", state: "done" })],
      () => [use("reply", { body: "The site has three pages.", state: "done" })],
    ]);
    const { store, slack, mention } = setup(model, { U1: { email: "ana@example.com" } });
    await mention("<@UBOT> add an about page");
    await mention("<@UBOT> and a team page", { ts: "1700000002.000100", thread: "1700000001.000100" });
    expect(releasesIn(store)).toEqual(["outboard/add-an-about-page"]);
    expect(dec(await store.read("outboard/add-an-about-page", "outboard/content/pages/team.md"))).toBe("# Team\n");
    // A new conversation's question changes nothing, so no release starts.
    await mention("<@UBOT> how many pages are there?", { ts: "1700000003.000100" });
    expect(releasesIn(store)).toEqual(["outboard/add-an-about-page"]);
    expect(slack.said().at(-1)).toMatchObject({ thread_ts: "1700000003.000100", metadata: { event_payload: { release: "" } } });
  });

  it("works in an open release the person names, from any thread", async () => {
    const { model, seen } = scripted([
      (req) => {
        expect(JSON.stringify(req.messages[0]!.content)).toContain("The site's open releases: “Spring launch” (spring-launch)");
        return [use("use_release", { release: "nope" })];
      },
      (req) => {
        expect((req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!.is_error).toBe(true);
        return [use("use_release", { release: "spring-launch" })];
      },
      () => [use("write_file", { path: "outboard/content/pages/about.md", content: "# About\n", message: "About page" })],
      () => [use("reply", { body: "Added an About page to Spring launch.", state: "done" })],
    ]);
    const { outboard, store, slack, mention } = setup(model, { U1: { email: "ana@example.com" } });
    const ana = await signIn(outboard, "ana@example.com");
    await ana.json("POST", "/outboard/api/releases", { name: "Spring launch" });
    await mention("<@UBOT> add an about page to the Spring launch release");
    expect(seen).toHaveLength(4);
    expect(releasesIn(store)).toEqual(["outboard/spring-launch"]);
    expect(dec(await store.read("outboard/spring-launch", "outboard/content/pages/about.md"))).toBe("# About\n");
    expect(slack.said()[0]).toMatchObject({ metadata: { event_payload: { release: "spring-launch" } } });
    expect(String(slack.said()[0]!.text)).toContain("Draft: *Spring launch*");
  });

  it("takes requests only from people on the team in Outboard", async () => {
    const { model, seen } = scripted([]);
    const { slack, mention, store } = setup(model, { U9: { email: "stranger@example.com" }, U8: { email: "ana@example.com", is_restricted: true } });
    await mention("<@UBOT> change everything", { user: "U9" });
    await mention("<@UBOT> change everything", { user: "U8", ts: "1700000005.000100" });
    expect(seen).toHaveLength(0);
    expect(slack.said().map((s) => s.text)).toEqual([expect.stringContaining("only from people on Test Site’s team in Outboard"), expect.stringContaining("only from people on Test Site’s team in Outboard")]);
    expect(releasesIn(store)).toEqual([]);
  });

  it("asks the agent the mention names, and keeps a commenter to content without a release of their own", async () => {
    const { model, seen } = scripted([
      () => [use("write_file", { path: "outboard/content/pages/about.md", content: "# About\n", message: "About page" })],
      (req) => {
        const results = req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[];
        expect(results[0]!.is_error).toBe(true);
        expect(String(results[0]!.content)).toContain("can’t start a release");
        return [use("reply", { body: "I need someone who can start a release.", state: "question" })];
      },
    ]);
    const { slack, mention } = setup(model, { U3: { email: "bo@example.com" } });
    await mention("<@UBOT> @designer add an about page", { user: "U3" });
    expect(JSON.stringify(seen[0]!.messages[0]!.content)).toContain("may change content only");
    expect(slack.said()[0]).toMatchObject({ username: "Designer" });
  });

  it("hands the run to the host's queue where it has one, as a comment's run is", async () => {
    const jobs: unknown[] = [];
    const { outboard } = testOutboard({ slack: { token: "xoxb-test", signingSecret: SECRET, api: "https://slack.test/api", fetch: fakeSlack({}).fetch }, agentDispatch: async (job) => void jobs.push(job) });
    const body = JSON.stringify({ type: "event_callback", event: { type: "app_mention", channel: "C1", user: "U1", text: "<@UBOT> hi", ts: "1700000001.000100" } });
    const res = await outboard.handle(new Request("http://localhost/outboard/slack/events", { method: "POST", headers: { "content-type": "application/json", ...(await sign(body)) }, body }));
    await outboard.idle();
    expect(res!.status).toBe(200);
    expect(jobs).toEqual([expect.objectContaining({ slack: { channel: "C1", user: "U1", text: "<@UBOT> hi", ts: "1700000001.000100", thread: "1700000001.000100" } })]);
    // Slack sending it again (a slow answer) starts nothing more.
    await outboard.handle(new Request("http://localhost/outboard/slack/events", { method: "POST", headers: { "content-type": "application/json", "x-slack-retry-num": "1", ...(await sign(body)) }, body }));
    await outboard.idle();
    expect(jobs).toHaveLength(1);
  });
});
