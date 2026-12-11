// An agent's quick path: a scripted model stands in for the
// writer's quick model, so the path — the block a comment is on, one
// turn, the change and the reply in one commit — runs exactly as it would
// with a key, and a request handed on reaches the thinking model untouched.

import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Anthropic } from "@nocodesupplyco/outboard-models/writer";
import type { AgentModel } from "../src/server/agent.js";
import { quickFor, readQuick, requestOf, shownOf } from "../src/server/quick.js";
import { memoryStore } from "../src/server/store.js";
import type { Thread } from "../src/server/types.js";
import { CONFIG, signIn, testOutboard, USERS } from "./helpers.js";

const PLAIN = fileURLToPath(new URL("../../../fixtures/corpus-plain", import.meta.url));
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");

const plan = (id: string, title: string) => ({
  id: `b.plan-${id}`,
  type: "item",
  title,
  ...(id === "team" ? { attrs: { plan: "team", badge: "Most popular" } } : {}),
  blocks: [
    { id: `b.plan-${id}-copy`, type: "text", content: [{ t: `${title} copy.` }] },
    ...(id === "team" ? [{ id: "b.plan-team-list", type: "list", ordered: false, items: [[{ t: "Unlimited collaborators" }], [{ t: "Approval workflows" }]] }] : []),
  ],
});
const PRICING = {
  $schema: "corpus/content/v0.1",
  id: "page.pricing",
  meta: { title: "Pricing", description: "Plans.", intent: "conversion", canonicalUrl: "/pricing" },
  blocks: [
    { id: "b.hero", type: "section", title: "Plans for every team", subtitle: "Pick the one that fits.", blocks: [] },
    { id: "b.plans", type: "section", title: "Plans", blocks: [{ id: "b.plans-group", type: "group", items: [plan("starter", "Starter"), plan("team", "Team"), plan("enterprise", "Enterprise")] }] },
    { id: "b.faq", type: "section", title: "Questions", blocks: [] },
  ],
};


type Call = { name: string; input: Record<string, unknown> };
type Asked = { model: string; effort: unknown; system: string; ask: { request: string; commentLeftOn: Record<string, unknown>; around: { of: string; order: { id: string; is: string }[] }[]; content: { id: string } } };

/** The writer, scripted: a turn offered the quick tools answers with
 *  `quick` (a tool call, or a function of what it was asked; null: words
 *  and no tool); any other turn is the thinking model's, which says it
 *  was asked so a test sees the hand-off. */
function models(quick: Call | null | ((asked: Asked) => Call | null | Promise<never>)) {
  const asked: Asked[] = [];
  let thinking = 0;
  const message = (model: string, content: unknown[], stop: string) => ({ id: "m", type: "message", role: "assistant", model, content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 7 } }) as unknown as Anthropic.Message;
  const model: AgentModel = async (req) => {
    if (req.tools?.some((t) => t.name === "edit_block")) {
      const a: Asked = { model: req.model!, effort: req.effort, system: (req.system as { text: string }[])[0]!.text, ask: JSON.parse(req.messages[0]!.content as string) };
      asked.push(a);
      const call = typeof quick === "function" ? await quick(a) : quick;
      return call ? message(req.model!, [{ type: "tool_use", id: "q1", name: call.name, input: call.input }], "tool_use") : message(req.model!, [{ type: "text", text: "Hm." }], "end_turn");
    }
    thinking++;
    return message(req.model ?? "", [{ type: "tool_use", id: `t${thinking}`, name: "reply", input: { body: "On it, the long way.", state: "done" } }], "tool_use");
  };
  return { model, asked, thinking: () => thinking };
}

function setup(quick: Parameters<typeof models>[0], agent: Record<string, unknown> = {}, picture: number[] = []) {
  const repo = mkdtempSync(join(tmpdir(), "outboard-quick-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  writeFileSync(join(repo, "outboard/content/pages/pricing/content.json"), `${JSON.stringify(PRICING, null, 2)}\n`);
  const agents = [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin", ...agent }];
  const store = memoryStore({
    files: {
      "outboard/users.json": JSON.stringify(USERS),
      "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents }),
      "outboard/content/pages/pricing/content.json": `${JSON.stringify(PRICING, null, 2)}\n`,
    },
  });
  const m = models(quick);
  const shots: { url: string; width?: number; colorScheme?: string }[] = [];
  const siteFetch = (async () => new Response("<html><body><h1>Plans</h1></body></html>", { headers: { "content-type": "text/html" } })) as typeof fetch;
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: m.model, localUrl: "http://site.test", capturer: { capture: async (req: unknown) => (shots.push(req as { url: string }), new Uint8Array(picture)) } as never });
  return { outboard, store, shots, ...m };
}

const onStarter = { selector: "[data-block=\"b.plan-starter\"] h3", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path: "b.plan-starter.title" }, text: "Starter" };
const onSubtitle = { selector: "[data-outboard-field=\"pages/pricing#b.hero.subtitle\"]", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path: "b.hero.subtitle" }, text: "Pick the one that fits." };
const onBadge = { selector: "[data-outboard-field=\"pages/pricing#b.plan-team.attrs.badge\"]", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path: "b.plan-team.attrs.badge" }, text: "Most popular" };
const onBullet = { selector: "li", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path: "b.plan-team-list.items.0" }, text: "Unlimited collaborators" };
const onCopy = { selector: "p", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path: "b.plan-starter-copy.content" }, text: "Starter copy." };
/** A pin on the card's own frame: no field, the block it is. */
const onCard = { selector: "div[data-block=\"b.plan-starter\"]", offset: { x: 0.9, y: 0.4 }, block: { entry: "pages/pricing", id: "b.plan-starter" }, text: "Starter Starter copy." };
const order = async (store: ReturnType<typeof memoryStore>) => JSON.parse(dec(await store.read("main", "outboard/content/pages/pricing/content.json"))).blocks[1].blocks[0].items.map((i: { id: string }) => i.id);

const page = async (store: ReturnType<typeof memoryStore>) => JSON.parse(dec(await store.read("main", "outboard/content/pages/pricing/content.json")));
const post = async (outboard: ReturnType<typeof setup>["outboard"], anchor: unknown, body: string) => {
  const cobie = await signIn(outboard, "cobie@example.com");
  const res = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor, meta: {}, body });
  expect(res.status).toBe(201);
  return res.body as Thread;
};

describe("an agent's quick path", () => {
  it("rewords a card in one turn: the block as edited, in one commit with its reply, and answers the comment with it", async () => {
    const { outboard, store, asked, thinking } = setup({ name: "edit_block", input: { id: "b.plan-starter", block: { ...plan("starter", "Solo"), attrs: { badge: "New" } }, said: "Renamed the card to “Solo” and gave it a “New” badge." } });
    const before = store.commits.length;
    const thread = await post(outboard, onStarter, "@claude call this Solo and give it a New badge");
    // The answer to the comment already carries the reply and what the page can show of the change.
    expect(thread.agent?.state).toBe("done");
    expect(thread.comments.at(-1)).toMatchObject({ author: "claude", kind: "agent", body: "Renamed the card to “Solo” and gave it a “New” badge.", change: { kind: "edit", entry: "pages/pricing", id: "b.plan-starter", set: { title: "Solo" } } });
    // The reply keeps what a page shows, not the block.
    expect((thread.comments.at(-1)!.change as Record<string, unknown>).block).toBeUndefined();
    expect(thread.agent?.timing?.steps).toMatchObject([{ step: "read" }, { step: "quick turn", tokens: 7 }]);
    await outboard.idle();
    const starter = (await page(store)).blocks[1].blocks[0].items[0];
    expect(starter).toMatchObject({ id: "b.plan-starter", type: "item", title: "Solo", attrs: { badge: "New" }, blocks: [{ id: "b.plan-starter-copy" }] });
    // The comment, then one commit as the agent: the content and the reply together.
    const mine = store.commits.slice(before);
    expect(mine.map((c) => c.message)).toEqual(["Comment #1 on /pricing", "Edit pages/pricing · b.plan-starter (#1)"]);
    expect(mine[1]!.author.name).toBe("Claude");
    expect(thinking()).toBe(0);
    // One turn of the writer's quick model, at low effort, on the section the comment is in.
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ model: "claude-haiku-5-5", effort: "low" });
    expect(asked[0]!.system).toMatch(/^You are Claude, the agent built into Outboard/);
    expect(asked[0]!.ask.request).toBe("call this Solo and give it a New badge");
    expect(asked[0]!.ask.commentLeftOn).toEqual({ block: "b.plan-starter", is: "card “Starter”", line: "title", lineIs: "Starter", wordsThere: "Starter" });
    expect(asked[0]!.ask.content.id).toBe("b.plans");
    expect(asked[0]!.ask.around[0]!.order.map((o) => o.id)).toEqual(["b.plan-starter", "b.plan-team", "b.plan-enterprise"]);
  });

  it("takes out just the line a comment points at, a badge and not its card", async () => {
    const a = setup({ name: "remove", input: { id: "b.hero", field: "subtitle", said: "Removed the subtitle." } });
    const thread = await post(a.outboard, onSubtitle, "@claude remove just this subtitle, not the whole section");
    expect(thread.comments.at(-1)).toMatchObject({ author: "claude", change: { kind: "remove", entry: "pages/pricing", id: "b.hero", field: "subtitle" } });
    await a.outboard.idle();
    expect((await page(a.store)).blocks[0]).toEqual({ id: "b.hero", type: "section", title: "Plans for every team", blocks: [] });
    expect(a.store.commits.at(-1)!.message).toBe("Remove pages/pricing · b.hero.subtitle (#1)");

    const b = setup({ name: "remove", input: { id: "b.plan-team", field: "attrs.badge", said: "Removed the “Most popular” badge." } });
    await post(b.outboard, onBadge, "@claude remove this");
    await b.outboard.idle();
    const team = (await page(b.store)).blocks[1].blocks[0].items[1];
    expect(team.attrs).toEqual({ plan: "team" });
    expect(b.asked[0]!.ask.commentLeftOn).toMatchObject({ block: "b.plan-team", line: "attrs.badge", lineIs: "Most popular" });
    expect(b.thinking()).toBe(0);
  });

  it("moves a card pinned on its own frame, the ids kept", async () => {
    const { outboard, store, thinking } = setup({ name: "move", input: { id: "b.plan-starter", after: "b.plan-enterprise", said: "Moved Starter to the end." } });
    const thread = await post(outboard, onCard, "@claude move this to come last");
    expect(thread.anchor?.block).toEqual({ entry: "pages/pricing", id: "b.plan-starter" });
    expect(thread.comments.at(-1)).toMatchObject({ change: { kind: "move", id: "b.plan-starter", after: "b.plan-enterprise" } });
    await outboard.idle();
    expect(await order(store)).toEqual(["b.plan-team", "b.plan-enterprise", "b.plan-starter"]);
    expect(thinking()).toBe(0);
  });

  it("edits one bullet of a list, which no line of its own could reach", async () => {
    const list = { id: "b.plan-team-list", type: "list", ordered: false, items: [[{ t: "Unlimited seats" }], [{ t: "Approval workflows" }]] };
    const { outboard, store } = setup({ name: "edit_block", input: { id: "b.plan-team-list", block: list, said: "Changed the first point to “Unlimited seats”." } });
    await post(outboard, onBullet, "@claude say seats instead of collaborators");
    await outboard.idle();
    expect((await page(store)).blocks[1].blocks[0].items[1].blocks[1]).toEqual(list);
  });

  it("asks while the comment is saved, and answers with the change before its commit", async () => {
    const { outboard, store, asked, thinking } = setup({ name: "remove", input: { id: "b.plan-starter", said: "Removed the Starter card." } });
    // A store whose commits take a while, as a hosted one's do.
    const commit = store.commit.bind(store);
    const seen: string[] = [];
    store.commit = async (branch, changes, message, author) => {
      seen.push(`${message}: ${asked.length} asked`);
      await new Promise((r) => setTimeout(r, 450));
      return commit(branch, changes, message, author);
    };
    const thread = await post(outboard, onStarter, "@claude remove this card");
    // The comment as saved, and the change on its way: nothing of the agent's is written yet.
    expect(thread.comments).toHaveLength(1);
    expect(thread.agent?.state).toBe("queued");
    expect(thread.coming).toEqual({ kind: "remove", entry: "pages/pricing", id: "b.plan-starter" });
    expect(await order(store)).toHaveLength(3);
    await outboard.idle();
    expect(await order(store)).toEqual(["b.plan-team", "b.plan-enterprise"]);
    const saved = JSON.parse(dec(await store.read("main", "outboard/threads/main/1.json"))) as Thread;
    expect(saved.coming).toBeUndefined();
    expect(saved.comments.at(-1)).toMatchObject({ author: "claude", change: thread.coming });
    expect(asked).toHaveLength(1);
    expect(seen.at(-1)).toBe("Remove pages/pricing · b.plan-starter (#1): 1 asked");
    expect(thinking()).toBe(0);
  });

  it("hands the thinking model what it hands off, answers in words, or gets wrong, writing nothing", async () => {
    const wrong: (Call | null)[] = [
      { name: "hand_off", input: { why: "Needs the page's styles." } },
      null,
      // A block it wasn't shown.
      { name: "remove", input: { id: "b.footer", said: "Removed it." } },
      // Another type under the same id, an id already on the page, a shape the schema refuses.
      { name: "edit_block", input: { id: "b.plan-starter", block: { id: "b.plan-starter", type: "text", content: [{ t: "Hi" }] }, said: "Done." } },
      { name: "edit_block", input: { id: "b.plan-starter", block: { ...plan("starter", "Starter"), blocks: [{ id: "b.hero", type: "text", content: [{ t: "Hi" }] }] }, said: "Done." } },
      { name: "edit_block", input: { id: "b.plan-starter", block: { ...plan("starter", "Starter"), title: 4 }, said: "Done." } },
      // No reply to give.
      { name: "remove", input: { id: "b.plan-starter", said: " " } },
    ];
    for (const quick of wrong) {
      const { outboard, store, thinking } = setup(quick);
      const before = dec(await store.read("main", "outboard/content/pages/pricing/content.json"));
      const thread = await post(outboard, onStarter, "@claude make this card feel friendlier");
      expect(thread.agent?.state).toBe("queued");
      await outboard.idle();
      expect(thinking()).toBe(1);
      expect(dec(await store.read("main", "outboard/content/pages/pricing/content.json"))).toBe(before);
    }
  });

  it("is skipped when switched off or the agent is a connected session's, and a failing turn only costs the hand-off", async () => {
    const off = setup({ name: "remove", input: { id: "b.plan-starter", said: "Removed." } }, { quickModel: "off" });
    await post(off.outboard, onStarter, "@claude remove this card");
    await off.outboard.idle();
    expect([off.asked.length, off.thinking()]).toEqual([0, 1]);

    const session = setup({ name: "remove", input: { id: "b.plan-starter", said: "Removed." } }, { runtime: "session" });
    await post(session.outboard, onStarter, "@claude remove this card");
    await session.outboard.idle();
    expect([session.asked.length, session.thinking()]).toEqual([0, 0]);
    expect(await order(session.store)).toHaveLength(3);

    const failing = setup(() => Promise.reject(new Error("HTTP 529")));
    await post(failing.outboard, onStarter, "@claude remove this card");
    await failing.outboard.idle();
    expect(failing.thinking()).toBe(1);
    expect(await order(failing.store)).toHaveLength(3);
  });

  it("runs on the agent's own quick model when it names one, and works a reply in the thread the same way", async () => {
    const { outboard, store, asked } = setup({ name: "remove", input: { id: "b.plan-starter", said: "Took it out." } }, { quickModel: "claude-sonnet-5-5" });
    const cobie = await signIn(outboard, "cobie@example.com");
    // A plain comment first: no agent asked.
    const first = (await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: onStarter, meta: {}, body: "Do we still sell this?" })).body as Thread;
    expect(asked).toHaveLength(0);
    const res = await cobie.json("POST", `/outboard/api/threads/main/${first.number}/comments`, { body: "@claude no, take it out" });
    expect((res.body as Thread).comments.at(-1)).toMatchObject({ body: "Took it out.", change: { kind: "remove", id: "b.plan-starter" } });
    expect(asked[0]!.model).toBe("claude-sonnet-5-5");
    expect((asked[0]!.ask as unknown as { earlierInThread: unknown }).earlierInThread).toEqual([{ from: "cobie", said: "Do we still sell this?" }]);
    await outboard.idle();
    expect(await order(store)).toEqual(["b.plan-team", "b.plan-enterprise"]);
  });
});

describe("a quick answer to a question", () => {
  it("answers a question in a comment pinned to nothing, in the reply's own commit, with no page and the thread left open", async () => {
    const { outboard, store, asked, thinking, shots } = setup({ name: "answer", input: { said: "I added it because every finished change gets a picture of the page. A question gets none now." } });
    const before = store.commits.length;
    const thread = await post(outboard, null, "@claude why did you add a screenshot?");
    expect(thread.agent?.state).toBe("done");
    expect(thread.comments.at(-1)).toMatchObject({ author: "claude", kind: "agent", body: "I added it because every finished change gets a picture of the page. A question gets none now." });
    expect(thread.comments.at(-1)!.change).toBeUndefined();
    expect(thread.resolved).toBeNull();
    await outboard.idle();
    expect(store.commits.slice(before).map((c) => c.message)).toEqual(["Comment #1 on /pricing", "Reply on #1"]);
    expect(thinking()).toBe(0);
    expect(shots).toHaveLength(0);
    // It saw the thread alone, and was told so.
    expect(asked[0]!.ask.request).toBe("why did you add a screenshot?");
    expect(asked[0]!.ask).not.toHaveProperty("content");
    expect(JSON.stringify(asked[0]!.ask)).toContain("isn't pinned to any of the page's content");
    expect(asked[0]!.system).toContain("answer replies in words and changes nothing");
  });

  it("answers about the content a comment is pinned to, changing nothing", async () => {
    const { outboard, store, thinking } = setup({ name: "answer", input: { said: "It says “Starter copy.”" } });
    const content = dec(await store.read("main", "outboard/content/pages/pricing/content.json"));
    const thread = await post(outboard, onStarter, "@claude what does this card say?");
    expect(thread.comments.at(-1)).toMatchObject({ author: "claude", body: "It says “Starter copy.”" });
    await outboard.idle();
    expect(thinking()).toBe(0);
    expect(dec(await store.read("main", "outboard/content/pages/pricing/content.json"))).toBe(content);
  });

  it("leaves a request pinned to nothing that isn't a question to the thinking model, without asking the quick one", async () => {
    const { outboard, asked, thinking } = setup({ name: "answer", input: { said: "Sure." } });
    const thread = await post(outboard, null, "@claude make the footer darker");
    expect(thread.agent?.state).toBe("queued");
    await outboard.idle();
    expect(asked).toHaveLength(0);
    expect(thinking()).toBe(1);
  });
});

describe("a quick change ends as a full run's does", () => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3];
  it("resolves the thread, and adds its after picture to the reply in a commit of its own", async () => {
    const { outboard, store, shots } = setup({ name: "remove", input: { id: "b.plan-starter", said: "Removed the Starter card." } }, {}, PNG);
    const cobie = await signIn(outboard, "cobie@example.com");
    const before = store.commits.length;
    const res = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: onStarter, meta: { viewport: { width: 390, height: 844 }, colorScheme: "dark" }, body: "@claude remove this card" });
    const thread = res.body as Thread;
    expect(thread.resolved).toMatchObject({ by: "claude" });
    await outboard.idle();
    expect(store.commits.slice(before).map((c) => c.message)).toEqual(["Comment #1 on /pricing", "Remove pages/pricing · b.plan-starter (#1)", "Picture for #1"]);
    const saved = JSON.parse(dec(await store.read("main", "outboard/threads/main/1.json"))) as Thread;
    expect(saved.comments.at(-1)!.attachments).toEqual(["1.c2.png"]);
    expect(saved.resolved).toMatchObject({ by: "claude" });
    expect(saved.agent?.timing?.steps.map((s) => s.step)).toEqual(["read", "quick turn", "after picture"]);
    // The page as the comment saw it.
    expect(shots).toEqual([{ url: "http://site.test/pricing", width: 390, height: 844, colorScheme: "dark", cookies: [{ name: "outboard_pass", value: expect.any(String) }] }]);
  });

  it("leaves the thread open when the model says someone should look", async () => {
    const { outboard } = setup({ name: "edit_block", input: { id: "b.plan-starter", block: plan("starter", "Solo"), said: "Renamed it to “Solo”. Check the name reads right.", check: true } });
    const thread = await post(outboard, onStarter, "@claude give this a snappier name");
    expect(thread.agent?.state).toBe("done");
    expect(thread.resolved).toBeNull();
    await outboard.idle();
  });
});

describe("what the quick turn is asked, and what is read of it", () => {
  const thread = (over: Partial<Thread> = {}): Thread =>
    ({ id: "main/1", scope: "main", number: 1, page: { path: "/pricing" }, anchor: onStarter, meta: {}, tags: [], resolved: null, comments: [{ id: "c1", author: "cobie", body: "@claude move this up one", at: "" }], ...over }) as Thread;
  const entry = { id: "pages/pricing", kind: "page", file: "pages/pricing/content.json", data: PRICING } as never;
  const use = (name: string, input: unknown) => ({ stop_reason: "tool_use" as const, content: [{ type: "tool_use", id: "q", name, input }] as never });

  it("shows the section the comment is in, and names every block the turn may touch", () => {
    const ask = quickFor(thread(), entry)!;
    expect([...ask.ids].sort()).toEqual(["b.faq", "b.hero", "b.plan-enterprise", "b.plan-enterprise-copy", "b.plan-starter", "b.plan-starter-copy", "b.plan-team", "b.plan-team-copy", "b.plan-team-list", "b.plans", "b.plans-group"]);
    const said = JSON.parse(ask.text);
    expect(said.around.map((a: { of: string }) => a.of)).toEqual(["b.plans-group (list “Starter”)", "b.plans (section “Plans”)", "the page"]);
    expect(requestOf(thread())).toBe("move this up one");
    // A paragraph's words are the paragraph; a pin on a card's frame has no line.
    expect(JSON.parse(quickFor(thread({ anchor: onCopy }), entry)!.text).commentLeftOn).toMatchObject({ block: "b.plan-starter-copy", line: "content" });
    expect(JSON.parse(quickFor(thread({ anchor: onCard }), entry)!.text).commentLeftOn.line).toBeUndefined();
  });

  it("offers nothing for a chat, a comment on no content, a marked area or attached files", () => {
    expect(quickFor(thread({ anchor: null }), entry)).toBeNull();
    expect(quickFor(thread({ anchor: { ...onStarter, area: { x: 0, y: 0, w: 1, h: 1 } } }), entry)).toBeNull();
    expect(quickFor(thread({ comments: [{ id: "c1", author: "cobie", body: "@claude use this", at: "", attachments: ["1.c1.a.png"] }] }), entry)).toBeNull();
    expect(quickFor(thread({ comments: [{ id: "c1", author: "cobie", body: `@claude ${"long ".repeat(250)}`, at: "" }] }), entry)).toBeNull();
  });

  it("asks a question pinned to nothing with the thread alone, and nothing else pinned to nothing", () => {
    const ask = quickFor(thread({ anchor: null, comments: [{ id: "c1", author: "cobie", body: "@claude can you change pages?", at: "" }] }), null)!;
    expect(ask.ids.size).toBe(0);
    expect(JSON.parse(ask.text)).toMatchObject({ request: "can you change pages?", page: "/pricing" });
    expect(quickFor(thread({ anchor: null, comments: [{ id: "c1", author: "cobie", body: "@claude is this live yet", at: "" }] }), null)).not.toBeNull();
    expect(quickFor(thread({ anchor: null, comments: [{ id: "c1", author: "cobie", body: "@claude make the footer darker", at: "" }] }), null)).toBeNull();
    // A link is the full agent's to read.
    expect(quickFor(thread({ anchor: null, comments: [{ id: "c1", author: "cobie", body: "@claude can you read https://docs.google.com/document/d/x?", at: "" }] }), null)).toBeNull();
    expect(quickFor(thread({ anchor: null, comments: [{ id: "c1", author: "cobie", body: "@claude read https://docs.google.com/document/d/x", at: "" }, { id: "c2", author: "claude", kind: "question", body: "I couldn't open it.", at: "" }, { id: "c3", author: "cobie", body: "I shared it, try again?", at: "" }] }), null)).toBeNull();
    // An answer changes nothing and keeps the thread open; with no content shown, nothing else is taken.
    expect(readQuick(ask, use("answer", { said: "Yes, I can." }), null)).toEqual({ made: null, said: "Yes, I can.", check: true });
    expect(readQuick(ask, use("answer", { said: " " }), null)).toBeNull();
    expect(readQuick(ask, use("remove", { id: "b.hero", said: "Removed." }), null)).toBeNull();
  });

  it("reads one tool call on a block it was shown, with a reply; anything else hands on", () => {
    const ask = quickFor(thread(), entry)!;
    expect(readQuick(ask, use("move", { id: "b.plan-starter", after: "b.plan-team", said: "Moved it down one." }), "pages/pricing")).toEqual({ made: { kind: "move", entry: "pages/pricing", id: "b.plan-starter", after: "b.plan-team" }, said: "Moved it down one.", check: false });
    expect(readQuick(ask, use("move", { id: "b.plan-starter", after: null, said: "First now." }), "pages/pricing")?.made).toMatchObject({ after: null });
    expect(readQuick(ask, use("move", { id: "b.plan-starter", after: "b.plan-starter", said: "x" }), "pages/pricing")).toBeNull();
    expect(readQuick(ask, use("move", { id: "b.plan-starter", after: "b.elsewhere", said: "x" }), "pages/pricing")).toBeNull();
    expect(readQuick(ask, use("remove", { id: "b.plan-starter", field: "blocks.0", said: "x" }), "pages/pricing")).toBeNull();
    expect(readQuick(ask, use("hand_off", { why: "styling" }), "pages/pricing")).toBeNull();
    expect(readQuick(ask, use("edit_block", { id: "b.plan-starter", block: [], said: "x" }), "pages/pricing")).toBeNull();
    const two = { stop_reason: "tool_use" as const, content: [...use("remove", { id: "b.hero", said: "x" }).content, ...use("remove", { id: "b.faq", said: "x" }).content] as never };
    expect(readQuick(ask, two, "pages/pricing")).toBeNull();
  });

  it("keeps of an edit what a page can show at once: the lines reworded and the lines taken out", () => {
    const team = plan("team", "Team");
    const edit = (block: Record<string, unknown>) => shownOf(entry, { kind: "edit", entry: "pages/pricing", id: "b.plan-team", block });
    expect(edit({ ...team, title: "Teams", attrs: { plan: "team", badge: "Best value" } })).toEqual({ kind: "edit", entry: "pages/pricing", id: "b.plan-team", set: { title: "Teams", "attrs.badge": "Best value" } });
    expect(edit({ ...team, attrs: { plan: "team" } })).toEqual({ kind: "edit", entry: "pages/pricing", id: "b.plan-team", drop: ["attrs.badge"] });
    // Words inside it are their own block's: the live layer swaps those in.
    expect(edit({ ...team, blocks: [] })).toEqual({ kind: "edit", entry: "pages/pricing", id: "b.plan-team" });
    expect(shownOf(entry, { kind: "edit", entry: "pages/pricing", id: "b.plan-team-copy", block: { id: "b.plan-team-copy", type: "text", content: [{ t: "New copy." }] } })).toMatchObject({ set: { content: "New copy." } });
  });
});

describe("an agent's two models in Settings", () => {
  it("saves a thinking and a quick model, offers the choices, puts the defaults back, and lets a decision model go", async () => {
    const { outboard, store } = setup(null, { decisionModel: "jev-latest" });
    const cobie = await signIn(outboard, "cobie@example.com");
    const got = (await cobie.json("GET", "/outboard/api/settings")).body as { agents: Record<string, unknown>[]; models: { thinking: { model: string; models: { id: string }[] }; quick: { model: string; models: { id: string }[] } } };
    expect(got.models.thinking.models.map((m) => m.id)).toContain("claude-opus-5-5");
    expect(got.models.quick).toMatchObject({ name: "Claude", model: "claude-haiku-5-5" });
    expect(got.agents[0]!.decisionModel).toBeUndefined();
    const base = { id: "claude", name: "Claude", context: "", skills: [] };
    const saved = await cobie.json("PUT", "/outboard/api/settings", { agents: [{ ...base, model: "claude-opus-5-5", quickModel: "off" }] });
    expect(saved.status).toBe(200);
    const config = async () => JSON.parse(dec(await store.read("main", "outboard/outboard.json"))).agents[0];
    expect(await config()).toMatchObject({ model: "claude-opus-5-5", quickModel: "off", runtime: "builtin" });
    // The retired key leaves the file with the first save.
    expect((await config()).decisionModel).toBeUndefined();
    // Left out keeps them; "" puts the default back.
    await cobie.json("PUT", "/outboard/api/settings", { agents: [{ ...base, name: "Claude B" }] });
    expect(await config()).toMatchObject({ model: "claude-opus-5-5", quickModel: "off" });
    await cobie.json("PUT", "/outboard/api/settings", { agents: [{ ...base, model: "", quickModel: "" }] });
    const now = await config();
    expect(now.model).toBeUndefined();
    expect(now.quickModel).toBeUndefined();
    expect((await cobie.json("PUT", "/outboard/api/settings", { agents: [{ ...base, quickModel: "not a model!" }] })).status).toBe(400);
  });
});
