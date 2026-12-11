// General updates draft before they go live: on a hosted site a
// change made outside any release collects on a standing draft, the live
// branch stays as it was until Publish, and the draft stays open after it.
// Locally the checked-out branch is the draft already.

import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Anthropic } from "@nocodesupplyco/outboard-models/writer";
import type { AgentModel } from "../src/server/agent.js";
import { GENERAL_BRANCH } from "../src/server/service.js";
import { conversationOf, publishOf } from "../src/server/threads.js";
import { memoryStore, type RepoStore } from "../src/server/store.js";
import { CONFIG, ORIGIN, signIn, testOutboard, USERS } from "./helpers.js";

const PLAIN = fileURLToPath(new URL("../../../fixtures/corpus-plain", import.meta.url));
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");

function setup(hosted: boolean, extra: { siteUrl?: string; site?: string; agentModel?: AgentModel; siteFetch?: typeof fetch } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "outboard-general-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  const files: Record<string, string> = { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...(extra.site === undefined ? CONFIG : { ...CONFIG, site: { ...CONFIG.site, url: extra.site } }), ...(extra.agentModel ? { agents: [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin", quickModel: "off" }] } : {}) }) };
  for (const rel of ["corpus.config.json", "pages/pricing/content.json", "claims/claims.json"]) files[`outboard/content/${rel}`] = readFileSync(join(repo, "outboard/content", rel), "utf8");
  const memory = memoryStore({ files });
  // A hosted deployment can't check a branch out.
  const store = (hosted ? { ...memory, switchTo: undefined, dirty: undefined } : memory) as RepoStore;
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch: extra.siteFetch ?? ((async () => new Response("", { status: 404 })) as typeof fetch), ...(extra.siteUrl ? { siteUrl: extra.siteUrl } : {}), ...(extra.agentModel ? { agentModel: extra.agentModel } : {}) });
  return { outboard, memory, store };
}

async function editPrice(c: Awaited<ReturnType<typeof signIn>>, value: string) {
  const view = await c.json("GET", "/outboard/api/entries?id=claim.price-team");
  return c.json("PUT", "/outboard/api/entries?id=claim.price-team", { version: view.body.version, doc: { ...view.body.doc, value } });
}

const after1 = (res: { body: { release: { draftSince?: string | null } } }) => res.body.release.draftSince;

describe("general updates on a hosted site", () => {
  it("answers the next page when a cancelled request's read never comes back", async () => {
    const { outboard, store } = setup(true);
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("GET", "/outboard/api/session")).status).toBe(200);
    // A reload on a Worker: the request's read is dropped, and never settles.
    const changes = store.changes.bind(store);
    let hang = true;
    store.changes = ((...args: Parameters<typeof changes>) => (hang ? new Promise<never>(() => undefined) : changes(...args))) as typeof changes;
    void cobie.json("GET", "/outboard/api/session");
    await new Promise((r) => setTimeout(r, 20));
    hang = false;
    // Nothing was held for it: this one answers at once, not after the lock's minute.
    const started = Date.now();
    expect((await cobie.json("GET", "/outboard/api/session")).status).toBe(200);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("has its agent pick up a request while the draft is open, its claim made where the thread lives", async () => {
    const model: AgentModel = async (req) => ({ id: "m", type: "message", role: "assistant", model: req.model, content: [{ type: "tool_use", id: "t1", name: "reply", input: { body: "On it.", state: "question" } }], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as Anthropic.Message;
    const { outboard, memory } = setup(true, { agentModel: model });
    const cobie = await signIn(outboard, "cobie@example.com");
    // An open draft: the agent's changes go there, the thread stays home.
    await editPrice(cobie, "$14");
    expect(await memory.branches(GENERAL_BRANCH)).toEqual([GENERAL_BRANCH]);
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude tighten the spacing" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    expect(body.threads[0].comments.map((c: { body: string }) => c.body)).toEqual(["@claude tighten the spacing", "On it."]);
  });

  it("collect on a draft, publish into the live branch, and stay open", async () => {
    const { outboard, memory } = setup(true);
    const cobie = await signIn(outboard, "cobie@example.com");
    const before = await cobie.json("GET", "/outboard/api/session");
    expect(before.body.scope).toBe("main");
    expect(before.body.release).toMatchObject({ slug: "main", name: "General updates", branch: GENERAL_BRANCH, published: null });
    expect(before.body.changed).toBe(0);
    // Not a release of its own: the menu lists releases, and general updates apart.
    expect(before.body.releases).toEqual([]);

    expect((await editPrice(cobie, "$14")).status).toBe(200);
    // The live branch is untouched; the change waits on the draft.
    expect(dec(await memory.read("main", "outboard/content/claims/claims.json"))).not.toContain("$14");
    expect(dec(await memory.read(GENERAL_BRANCH, "outboard/content/claims/claims.json"))).toContain("$14");
    expect((await cobie.json("GET", "/outboard/api/session")).body.changed).toBe(1);

    // It reviews and publishes as a release does.
    const review = await cobie.json("GET", "/outboard/api/releases/main/changes");
    expect(review.status).toBe(200);
    expect(review.body.content[0]).toMatchObject({ kind: "claims" });
    const pub = await cobie.json("POST", "/outboard/api/releases/main/publish", {});
    expect(pub.status).toBe(200);
    expect(pub.body.active).toBe("main");
    expect(dec(await memory.read("main", "outboard/content/claims/claims.json"))).toContain("$14");
    const after = await cobie.json("GET", "/outboard/api/session");
    expect(after.body.changed).toBe(0);
    expect(after.body.release.published).toBeNull();
    expect((await cobie.json("POST", "/outboard/api/releases/main/publish", {})).status).toBe(409);

    // The next change starts a new draft on top of what went live.
    expect((await editPrice(cobie, "$15")).status).toBe(200);
    expect((await cobie.json("GET", "/outboard/api/session")).body.changed).toBe(1);
    expect(dec(await memory.read("main", "outboard/content/claims/claims.json"))).toContain("$14");
  });

  it("waits for the merge's build, not the record of it", async () => {
    // The live site serves whatever commit `serving` says.
    let serving: string | null = null;
    const siteFetch = (async (url: string | URL | Request) => (String(url).endsWith("/outboard/api/build") && serving ? Response.json({ branch: "main", commit: serving }) : new Response("", { status: 404 }))) as typeof fetch;
    const { outboard, memory } = setup(true, { siteUrl: "https://site.example", siteFetch });
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await editPrice(cobie, "$14")).status).toBe(200);
    const pub = await cobie.json("POST", "/outboard/api/releases/main/publish", {});
    expect(pub.status).toBe(200);
    // The record of the publish lands after the merge; the merge is what builds.
    const head = (await memory.head!("main"))!;
    expect(pub.body.commit).toBeTruthy();
    expect(pub.body.commit).not.toBe(head);
    const published = async (commit: string) => (await cobie.json("GET", `/outboard/api/published?commit=${encodeURIComponent(commit)}`)).body;
    serving = "nothing-yet";
    expect((await published(pub.body.commit)).state).not.toBe("live");
    // Its build goes live: the publish is.
    serving = pub.body.commit;
    expect(await published(pub.body.commit)).toEqual({ state: "live" });
  });

  it("take the comments resolved before a publish out of Resolved", async () => {
    const { outboard, memory } = setup(true);
    const cobie = await signIn(outboard, "cobie@example.com");
    const post = (body: string) => cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body });
    expect((await cobie.json("GET", "/outboard/api/session")).body.release.publishes).toEqual([]);
    await post("Make the team price $14");
    await post("Still thinking about this one");
    await cobie.json("PATCH", "/outboard/api/threads/main/1", { resolved: true });
    expect((await cobie.json("POST", "/outboard/api/releases/main/pages", { add: ["/careers"] })).status).toBe(200);
    expect((await editPrice(cobie, "$14")).status).toBe(200);
    expect((await cobie.json("POST", "/outboard/api/releases/main/publish", {})).status).toBe(200);

    // The publish is recorded on the live branch, and went live in the one merge.
    const { publishes } = (await cobie.json("GET", "/outboard/api/session")).body.release;
    expect(publishes).toHaveLength(1);
    expect(publishes[0]).toMatchObject({ by: "cobie" });
    expect(JSON.parse(dec(await memory.read("main", "outboard/releases/main.json"))).publishes).toEqual(publishes);
    // The next draft starts empty: the pages added by hand went with it.
    expect(JSON.parse(dec(await memory.read("main", "outboard/releases/main.json"))).pages).toBeUndefined();
    // A page added after keeps the record.
    expect((await cobie.json("POST", "/outboard/api/releases/main/pages", { add: ["/about"] })).status).toBe(200);
    expect(JSON.parse(dec(await memory.read("main", "outboard/releases/main.json")))).toMatchObject({ pages: ["/about"], publishes });

    // Nothing is in draft now, so what's resolved is live.
    expect(after1(await cobie.json("GET", "/outboard/api/session"))).toBeNull();
    expect((await editPrice(cobie, "$15")).status).toBe(200);
    const since = after1(await cobie.json("GET", "/outboard/api/session"));
    expect(typeof since).toBe("string");

    // #1 went live with it; #2, still open, and one resolved after it, are in the draft.
    await cobie.json("PATCH", "/outboard/api/threads/main/2", { resolved: true });
    const { threads } = (await cobie.json("GET", "/outboard/api/threads?scope=main")).body;
    const by = (n: number) => threads.find((t: { number: number }) => t.number === n);
    expect(publishOf(by(1), publishes)).toEqual(publishes[0]);
    expect(publishOf(by(2), publishes)).toBeNull();
    // Review counts as the chat does: #1 is live, so only #2 is the draft's.
    expect((await cobie.json("GET", "/outboard/api/releases/main/changes")).body.conversation).toEqual({ total: 1, open: 0 });
  });

  it("starts the draft again after a discard leaves it with nothing", async () => {
    const { outboard, memory } = setup(true);
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await editPrice(cobie, "$14")).status).toBe(200);
    const first = after1(await cobie.json("GET", "/outboard/api/session"));
    expect(typeof first).toBe("string");
    // Discarded, the draft holds nothing: what's resolved now is live.
    expect((await cobie.json("POST", "/outboard/api/releases/main/discard", { files: ["outboard/content/claims/claims.json"] })).status).toBe(200);
    expect(after1(await cobie.json("GET", "/outboard/api/session"))).toBeNull();
    // The next change begins a new draft, not the discarded one's.
    expect((await editPrice(cobie, "$15")).status).toBe(200);
    const next = after1(await cobie.json("GET", "/outboard/api/session"));
    const edit = memory.commits.filter((c) => c.branch === GENERAL_BRANCH).at(-1)!;
    expect(next).toBe(edit.at);
    expect(next! > first!).toBe(true);
  });

  it("answers Review when a read a cancelled request began never comes back", async () => {
    const { outboard, store } = setup(true);
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await editPrice(cobie, "$14")).status).toBe(200);
    expect((await cobie.json("POST", "/outboard/api/releases/main/discard", { files: ["outboard/content/claims/claims.json"] })).status).toBe(200);
    expect((await editPrice(cobie, "$15")).status).toBe(200);
    // On a Worker, the read a cancelled request began never settles: here, the discard's compare.
    const changes = store.changes.bind(store);
    let hang = true;
    store.changes = ((base: string, head: string) => (hang && /^[0-9a-f]{40}$/.test(head) ? new Promise<never>(() => undefined) : changes(base, head))) as typeof changes;
    const started = Date.now();
    const review = await cobie.json("GET", "/outboard/api/releases/main/changes");
    expect(review.status).toBe(200);
    expect(review.body.content[0]).toMatchObject({ kind: "claims" });
    expect(Date.now() - started).toBeLessThan(5000);
    // Nothing that never settled is kept: once reads answer, so does the draft's start.
    hang = false;
    expect(typeof after1(await cobie.json("GET", "/outboard/api/session"))).toBe("string");
  });

  it("counts a release's comments as its chat does: threads, not replies, review items or what's live", () => {
    const at = (iso: string) => ({ resolved: { by: "cobie", at: iso } });
    const publishes = [{ by: "cobie", at: "2026-11-02T00:00:00Z" }];
    const threads = [
      at("2026-11-01T00:00:00Z"), // went live with the publish
      at("2026-11-03T00:00:00Z"), // resolved in this draft
      {}, // open
      { review: { type: "idea" } as never }, // an open review item reads in the inbox
    ];
    expect(conversationOf(threads, { publishes })).toEqual({ total: 2, open: 1 });
    // Before the draft took its first change, what was resolved is live too.
    expect(conversationOf(threads, { publishes, draftSince: "2026-11-04T00:00:00Z" })).toEqual({ total: 1, open: 1 });
    // Any other release keeps every comment it has.
    expect(conversationOf(threads, null)).toEqual({ total: 3, open: 1 });
  });

  it("arranges a draft's pages, and keeps the order through additions", async () => {
    const { outboard, memory } = setup(true);
    const cobie = await signIn(outboard, "cobie@example.com");
    const paths = async () => (await cobie.json("GET", "/outboard/api/releases/main/changes?pages=1")).body.pages.map((p: { path: string }) => p.path);
    expect((await cobie.json("POST", "/outboard/api/releases/main/pages", { add: ["/about", "/careers", "/pricing"] })).status).toBe(200);
    expect(await paths()).toEqual(["/about", "/careers", "/pricing"]);
    expect((await cobie.json("POST", "/outboard/api/releases/main/pages", { order: ["/pricing", "/about", "/careers"] })).status).toBe(200);
    expect(await paths()).toEqual(["/pricing", "/about", "/careers"]);
    expect(JSON.parse(dec(await memory.read("main", "outboard/releases/main.json")))).toMatchObject({ pages: ["/about", "/careers", "/pricing"], order: ["/pricing", "/about", "/careers"] });
    // A page added after goes at the end; one taken out leaves the order.
    await cobie.json("POST", "/outboard/api/releases/main/pages", { add: ["/contact"], remove: ["/about"] });
    expect(await paths()).toEqual(["/pricing", "/careers", "/contact"]);
    expect(JSON.parse(dec(await memory.read("main", "outboard/releases/main.json"))).order).toEqual(["/pricing", "/careers"]);
    // The same order again commits nothing.
    const before = memory.commits.length;
    await cobie.json("POST", "/outboard/api/releases/main/pages", { order: ["/pricing", "/careers"] });
    expect(memory.commits.length).toBe(before);
  });

  it("keeps a release named General apart from the draft", async () => {
    const { outboard } = setup(true);
    const cobie = await signIn(outboard, "cobie@example.com");
    const made = await cobie.json("POST", "/outboard/api/releases", { name: "General" });
    expect(made.body.slug).toBe("general-release");
  });
});

describe("general updates on a local checkout", () => {
  it("are the checked-out branch: no draft, nothing to publish", async () => {
    const { outboard, memory } = setup(false);
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("GET", "/outboard/api/session")).body.release).toBeNull();
    expect((await editPrice(cobie, "$14")).status).toBe(200);
    expect(dec(await memory.read("main", "outboard/content/claims/claims.json"))).toContain("$14");
    expect(await memory.branches(GENERAL_BRANCH)).toEqual([]);
  });
});

describe("the live site's address, for Open live site", () => {
  const live = async (outboard: ReturnType<typeof setup>["outboard"]) => (await (await signIn(outboard, "cobie@example.com")).json("GET", "/outboard/api/session")).body.live;

  it("is the site's own address, as an origin", async () => {
    expect(await live(setup(true, { siteUrl: "https://meridian.example/some/path" }).outboard)).toBe("https://meridian.example");
    expect(await live(setup(false, { site: "https://meridian.example/" }).outboard)).toBe("https://meridian.example");
  });

  it("is a hosted deployment's own address when the site names none", async () => {
    expect(await live(setup(true, { site: "" }).outboard)).toBe(ORIGIN);
  });

  it("is null in a checkout that names no site: nothing there is live", async () => {
    expect(await live(setup(false, { site: "" }).outboard)).toBeNull();
  });
});
