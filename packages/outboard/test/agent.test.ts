// The built-in agent (contracts §7): a scripted model stands in for the
// writer, so the loop — pick up, read, edit the corpus first, check, reply
// with a screenshot — runs exactly as it would with a key.

import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Anthropic, WriterUnavailable } from "@nocodesupplyco/outboard-models/writer";
import type { AgentModel } from "../src/server/agent.js";
import { runtimeOf } from "../src/server/agent.js";
import { CaptureIncomplete } from "../src/server/capture.js";
import { memoryStore, StoreChangedError } from "../src/server/store.js";
import { CONFIG, PNG_1PX, signIn, testOutboard, USERS } from "./helpers.js";
import { DOCX } from "./office-fixtures.js";

const PLAIN = fileURLToPath(new URL("../../../fixtures/corpus-plain", import.meta.url));
const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");

type Step = (req: Parameters<AgentModel>[0]) => Anthropic.ContentBlock[];
/** A model that plays the given turns in order, recording what it was sent. */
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
/** The tool results the model got back last turn. */
const lastResults = (req: Parameters<AgentModel>[0]) => (req.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[]).map((r) => ({ error: !!r.is_error, text: typeof r.content === "string" ? r.content : JSON.stringify(r.content) }));

// The full agent alone: the quick turn has tests of its own.
function setup(model: AgentModel, agents: Record<string, unknown>[] = [{ id: "claude", name: "Claude", context: "You edit the test site.", skills: [], runtime: "builtin", quickModel: "off" }], extra: Partial<Parameters<typeof testOutboard>[0]> = {}) {
  const repo = mkdtempSync(join(tmpdir(), "outboard-agent-"));
  cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
  const files: Record<string, string> = {
    "outboard/users.json": JSON.stringify(USERS),
    "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents }),
    "outboard/content/pages/pricing/content.json": readFileSync(join(repo, "outboard/content/pages/pricing/content.json"), "utf8"),
    "src/pages/pricing.astro": "<h1>Pricing</h1>\n",
  };
  const store = memoryStore({ files });
  const siteFetch = (async () => new Response(`<html><head><title>Pricing</title></head><body><main data-outboard-field="pages/pricing#b.hero.title"><h1>Plans for every team</h1></main></body></html>`, { headers: { "content-type": "text/html" } })) as typeof fetch;
  const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: model, localUrl: "http://site.test", ...extra });
  return { outboard, store };
}

describe("runtimeOf", () => {
  it("is the config's say, else builtin only with a writer", () => {
    expect(runtimeOf({ id: "a", name: "A", context: "", skills: [] }, false)).toBe("session");
    expect(runtimeOf({ id: "a", name: "A", context: "", skills: [] }, true)).toBe("builtin");
    expect(runtimeOf({ id: "a", name: "A", context: "", skills: [], runtime: "session" }, true)).toBe("session");
  });
});

describe("the built-in agent", () => {
  it("says what to install when the writer's SDK is missing, as its whole reply", async () => {
    const model: AgentModel = async () => {
      throw new WriterUnavailable();
    };
    const { outboard } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: {}, body: "@claude shorten the headline" });
    await outboard.idle();
    const thread = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(thread.comments.at(-1)).toMatchObject({ kind: "question", body: "The built-in agent needs Anthropic's SDK: run npm i @anthropic-ai/sdk." });
    expect(thread.agent.state).toBe("question");
  });

  it("adds pages to its request's release and lists them", async () => {
    const { model } = scripted([
      () => [use("release_pages", { add: ["/about", "/outboard/nope"] })],
      (req) => {
        expect(lastResults(req)[0]).toEqual({ error: false, text: "Added /about.\n/pricing — 1 open comment\n/about [added by hand]" });
        return [use("reply", { body: "Added the About page to the release.", state: "done" })];
      },
    ]);
    const { outboard, store } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: {}, body: "@claude add the about page to this release" });
    await outboard.idle();
    expect(JSON.parse(dec(await store.read("outboard/spring", "outboard/releases/spring.json"))).pages).toEqual(["/about"]);
    expect(store.commits.find((c) => c.message === "Add /about to “Spring”")!.author.name).toBe("Claude");
  });

  it("runs QA mode's own check with run_qa, filing its findings as itself", async () => {
    const { model } = scripted([
      () => [use("run_qa", { path: "/pricing" })],
      (req) => {
        expect(lastResults(req)[0]).toMatchObject({ error: false, text: expect.stringMatching(/^I checked \/pricing and found 2 problems\. Each is now a comment tagged QA/) });
        return [use("reply", { body: "Checked it: three things to fix, each a comment now.", state: "done" })];
      },
    ]);
    const { outboard, store } = setup(model, undefined, { spell: null, qaExternal: false });
    const cobie = await signIn(outboard, "cobie@example.com");
    // More than QA alone: the model reads it, and runs QA with its tool.
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "@claude QA the pricing page and tell me what's worst" });
    await outboard.idle();
    expect(store.commits.find((c) => c.message === "QA: 2 findings on /pricing")!.author.name).toBe("Claude");
  });

  it("is told the site's instructions and its skills, and leaves them to an admin", async () => {
    const { model, seen } = scripted([
      () => [use("edit_file", { path: ".claude/skills/brand-voice/SKILL.md", old_text: "Plain.", new_text: "Loud!", message: "Louder" })],
      (req) => {
        expect(lastResults(req)[0]).toMatchObject({ error: true, text: expect.stringMatching(/admin changes in Settings › Skills/) });
        return [use("reply", { body: "Done.", state: "done" })];
      },
    ]);
    const { outboard, store } = setup(model, [{ id: "claude", name: "Claude", context: "Words first.", skills: ["brand-voice"], runtime: "builtin" }]);
    await store.commit("main", [
      { path: "AGENTS.md", content: new TextEncoder().encode("Sentence case everywhere.\n") },
      { path: ".claude/skills/brand-voice/SKILL.md", content: new TextEncoder().encode("---\nname: brand-voice\ndescription: Any words on the site.\n---\nPlain.\n") },
      { path: ".claude/skills/mast-layout/SKILL.md", content: new TextEncoder().encode("---\nname: mast-layout\ndescription: Layout.\n---\nGrid.\n") },
    ], "Skills", { name: "Cobie", email: "c@x" });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude make the headline friendlier" });
    await outboard.idle();
    const system = seen[0]!.system as Anthropic.TextBlockParam[];
    expect(system[0]!.text).toContain("<instructions>\nSentence case everywhere.\n</instructions>");
    expect(system[0]!.text).toContain("- brand-voice (.claude/skills/brand-voice/SKILL.md): Any words on the site.");
    expect(system[0]!.text).not.toContain("mast-layout");
    expect(system[0]!.text).toContain("Your role here: Words first.");
    expect(dec(await store.read("main", ".claude/skills/brand-voice/SKILL.md"))).toContain("Plain.");
  });

  it("sees the page's problems, saved without their secrets", async () => {
    const { model, seen } = scripted([() => [use("reply", { body: "The hero image 404s; fixed its path.", state: "done" })]]);
    const { outboard, store } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    const problems = [
      { kind: "image", text: "https://cdn.test/hero.png?token=abc123" },
      { kind: "console", text: "Failed for sam@example.com with Bearer abcdef123456", count: 2 },
      { kind: "bogus", text: "dropped" },
    ];
    const t = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: { problems }, body: "@claude the picture is missing" });
    await outboard.idle();
    const saved = JSON.parse(dec(await store.read("main", `outboard/threads/${(t.body as { id: string }).id}.json`)));
    expect(saved.meta.problems).toEqual([
      { kind: "image", text: "https://cdn.test/hero.png?token=[redacted]" },
      { kind: "console", text: "Failed for [email] with Bearer [redacted]", count: 2 },
    ]);
    const first = JSON.stringify(seen[0]!.messages[0]);
    expect(first).toContain("meta.problems");
    expect(first).toContain("hero.png?token=[redacted]");
    expect(first).not.toContain("abc123");
  });

  it("reads the files people attached and puts one in the repository", async () => {
    const { model, seen } = scripted([
      () => [use("use_attachment", { file: "1.c1.New-Logo.png", path: "outboard/content/assets/logo.png", message: "New logo" })],
      (req) => {
        expect(lastResults(req)[0]!.text).toMatch(/Committed New-Logo.png as outboard\/content\/assets\/logo.png/);
        return [use("use_attachment", { file: "1.c1.nope.png", path: "outboard/content/assets/x.png", message: "x" })];
      },
      (req) => {
        expect(lastResults(req)[0]).toMatchObject({ error: true, text: expect.stringMatching(/isn’t attached to this thread/) });
        return [use("reply", { body: "Swapped in the new logo.", state: "done" })];
      },
    ]);
    const { outboard, store } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    const csv = Buffer.from("plan,price\nPro,29\n").toString("base64");
    const res = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude use this logo; prices attached", files: [{ name: "New Logo.png", data: PNG_1PX }, { name: "prices.csv", data: csv }] });
    expect(res.status).toBe(201);
    await outboard.idle();
    const first = seen[0]!.messages[0]!.content as Anthropic.ContentBlockParam[];
    expect(first.some((b) => b.type === "image")).toBe(true);
    expect(first.some((b) => b.type === "text" && b.text.includes("plan,price"))).toBe(true);
    expect((first[0] as Anthropic.TextBlockParam).text).toContain('"files": [\n        "1.c1.New-Logo.png"');
    expect(store.commits.find((c) => c.message === "New logo (#1)")).toMatchObject({ author: { name: "Claude" }, paths: ["outboard/content/assets/logo.png"] });
  });

  it("reads an attached Word file's words and a linked Google Sheet up front, and any other link on asking", async () => {
    const { model, seen } = scripted([
      () => [use("read_link", { url: "https://example.com/brief" })],
      (req) => {
        expect(lastResults(req)[0]!.text).toContain("Brief page");
        return [use("reply", { body: "Read them all.", state: "done" })];
      },
    ]);
    const siteFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://docs.google.com/spreadsheets/d/1SheetIdAbc/export?format=csv")) return new Response("plan,price\nTeam,49\n", { headers: { "content-type": "text/csv" } });
      if (url === "https://example.com/brief") return new Response("<html><head><title>Brief</title></head><body><main><p>Brief page</p></main></body></html>", { headers: { "content-type": "text/html" } });
      return new Response(`<html><head><title>Pricing</title></head><body><main><h1>Plans</h1></main></body></html>`, { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const { outboard } = setup(model, undefined, { siteFetch });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude prices are in https://docs.google.com/spreadsheets/d/1SheetIdAbc/edit#gid=0 and https://example.com/brief", files: [{ name: "brief.docx", data: Buffer.from(DOCX).toString("base64") }] });
    await outboard.idle();
    const first = (seen[0]!.messages[0]!.content as Anthropic.ContentBlockParam[]).flatMap((b) => (b.type === "text" ? [b.text] : []));
    expect(first.some((t) => t.includes("brief.docx") && t.includes("# Pricing brief"))).toBe(true);
    expect(first.some((t) => t.startsWith("Link https://docs.google.com/spreadsheets/d/1SheetIdAbc/edit#gid=0") && t.includes("Team,49"))).toBe(true);
    expect(first.some((t) => t.includes("example.com/brief") && t.includes("Brief page"))).toBe(false);
  });

  it("works a review item a person decided: the item and what was chosen are in its request", async () => {
    const { model, seen } = scripted([() => [use("reply", { body: "Added the refunds answer.", state: "done" })]]);
    const { outboard } = setup(model);
    const token = await outboard.agentToken("claude", "main");
    await outboard.handle(
      new Request("http://localhost:4400/outboard/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_review", arguments: { type: "seo.finding", title: "Answer refunds on /pricing", page: "/pricing", blocks: [{ kind: "quote", text: "Do you offer refunds?" }], actions: [{ kind: "agent", label: "Write It", ask: "Add a refunds answer to the pricing FAQ." }] } } }),
      }),
    );
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("POST", "/outboard/api/threads/main/1/review", { action: "Write It" })).status).toBe(200);
    await outboard.idle();
    const text = ((seen[0]!.messages[0]!.content as Anthropic.ContentBlockParam[])[0] as Anthropic.TextBlockParam).text;
    expect(text).toContain("This is a review item (seo.finding)");
    expect(text).toContain("the person chose “Write It”");
    expect(text).toContain('"review": {');
    expect(text).toContain("Do you offer refunds?");
  });

  it("hands a run to a dispatcher, and works it when the consumer asks", async () => {
    const { model } = scripted([() => [use("reply", { body: "Done here.", state: "done" })]]);
    const jobs: { thread: string; sent?: number }[] = [];
    const { outboard, store } = setup(model, undefined, { agentDispatch: async (job) => void jobs.push(job) });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude tidy this page" });
    await outboard.idle();
    // Dispatched, not run: the thread still waits.
    expect(jobs).toEqual([{ thread: "main/1", origin: "http://localhost:4400", sent: expect.any(Number) }]);
    expect((await cobie.json("GET", "/outboard/api/threads")).body.threads[0].agent.state).toBe("queued");

    // The consumer says when the job was sent: the run's timing tells the queue's part.
    await outboard.work("main/1", undefined, Date.now() - 1500);
    const done = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0].agent;
    expect(done.state).toBe("done");
    expect(done.timing.queue).toBeGreaterThanOrEqual(1500);
    expect(store.commits.map((c) => c.message)).toEqual(["Comment #1 on /pricing", "Claude started on #1", "Reply on #1"]);
    // Delivered twice, worked once.
    await outboard.work("main/1");
    expect(store.commits).toHaveLength(3);
  });

  it("asks its first turn while its pick-up is still being written, and acts only once it is", async () => {
    let started: () => void = () => undefined;
    let modelAsked = false;
    const { model } = scripted([() => ((modelAsked = true), started(), [use("reply", { body: "It says “Plans for every team”.", state: "done" })])]);
    const { outboard, store } = setup(model);
    const commit = store.commit.bind(store);
    store.commit = async (branch, changes, message, author) => {
      // The pick-up's commit lands only once the model has been asked.
      if (message.startsWith("Claude started")) await new Promise<void>((resolve) => (started = resolve));
      return commit(branch, changes, message, author);
    };
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude what does the heading say?" });
    await outboard.idle();
    expect(modelAsked).toBe(true);
    expect(store.commits.map((c) => c.message)).toEqual(["Comment #1 on /pricing", "Claude started on #1", "Reply on #1"]);
  });

  it("drops a turn asked for a pick-up another writer beat, and picks it up again", async () => {
    const { model, seen } = scripted([() => [use("reply", { body: "First go.", state: "done" })], () => [use("reply", { body: "Second go.", state: "done" })]]);
    const { outboard, store } = setup(model);
    const commit = store.commit.bind(store);
    let beaten = false;
    store.commit = async (branch, changes, message, author) => {
      if (message.startsWith("Claude started") && !beaten) {
        beaten = true;
        throw new StoreChangedError([changes[0]!.path]);
      }
      return commit(branch, changes, message, author);
    };
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude what does the heading say?" });
    await outboard.idle();
    expect(seen).toHaveLength(2);
    const t = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(t.comments.filter((c: { kind?: string }) => c.kind === "agent").map((c: { body: string }) => c.body)).toEqual(["Second go."]);
    expect(store.commits.map((c) => c.message)).toEqual(["Comment #1 on /pricing", "Claude started on #1", "Reply on #1"]);
  });

  it("shows no page on a reply that changed nothing", async () => {
    const shots: unknown[] = [];
    const capturer = { capture: async (req: unknown) => (shots.push(req), new Uint8Array(Buffer.from(PNG_1PX, "base64"))) };
    const { model } = scripted([() => [use("reply", { body: "The doc says “This is a test!”. Nothing to change.", state: "done" })]]);
    const { outboard } = setup(model, undefined, { capturer });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude can you read this doc?" });
    await outboard.idle();
    const thread = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
    expect(thread.comments.at(-1)).toMatchObject({ kind: "agent", body: "The doc says “This is a test!”. Nothing to change." });
    expect(thread.comments.at(-1).attachments ?? []).toEqual([]);
  });

  it("works a request: corpus first, a commit per change naming the thread, the check, a reply with a screenshot", async () => {
    const { model, seen } = scripted([
      () => [use("search_files", { text: "Pricing", dir: "outboard/content/pages" })],
      (req) => {
        expect(lastResults(req)[0]!.text).toContain("outboard/content/pages/pricing/content.json");
        return [use("read_file", { path: "outboard/content/pages/pricing/content.json" })];
      },
      (req) => {
        const text = lastResults(req)[0]!.text;
        expect(text).toMatch(/^\s+1 {2}\{/);
        return [use("edit_file", { path: "outboard/content/pages/pricing/content.json", old_text: '"title": "Pricing"', new_text: '"title": "Plans and pricing"', message: "Page title: Plans and pricing" })];
      },
      (req) => {
        // A commit to the corpus answers with the content check.
        expect(lastResults(req)[0]!.text).toMatch(/^Committed the change to outboard\/content\/pages\/pricing\/content\.json on main\.\nContent check: The corpus passes/);
        return [use("edit_file", { path: "outboard/outboard.json", old_text: "a", new_text: "b", message: "sneaky" }), use("check_content", {})];
      },
      (req) => {
        const [blocked, check] = lastResults(req);
        expect(blocked).toMatchObject({ error: true });
        expect(blocked!.text).toMatch(/Outboard’s own file/);
        expect(check!.text).toMatch(/passes/);
        return [use("reply", { body: "Renamed the page title to “Plans and pricing”.", state: "done", screenshot: { path: "/pricing", selector: "h1" } })];
      },
    ]);
    const { outboard, store } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    const t = await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing", title: "Pricing" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path: "meta.title" } }, meta: {}, body: "@claude call this page Plans and pricing" });
    expect(t.status).toBe(201);
    await outboard.idle();

    const page = dec(await store.read("main", "outboard/content/pages/pricing/content.json"));
    expect(page).toContain('"title": "Plans and pricing"');
    const messages = store.commits.map((c) => `${c.author.name}: ${c.message}`);
    expect(messages).toEqual(["Cobie Moss: Comment #1 on /pricing", "Claude: Claude started on #1", "Claude: Page title: Plans and pricing (#1)", "Claude: Reply on #1", "Claude: Picture for #1"]);
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    const thread = body.threads[0];
    expect(thread.agent.state).toBe("done");
    expect(thread.comments.at(-1)).toMatchObject({ author: "claude", kind: "agent", body: "Renamed the page title to “Plans and pricing”.", attachments: ["1.c2.png"] });
    // Where the run's time went: each model turn and tool, in order, with the reply.
    const timing = thread.agent.timing;
    expect(timing.ms).toBeGreaterThanOrEqual(0);
    expect(timing.queued).toBeGreaterThanOrEqual(0);
    expect(timing.steps[0].step).toBe("model");
    expect(timing.steps.map((x: { step: string }) => x.step)).toEqual(expect.arrayContaining(["model", "edit_file", "after picture"]));
    expect(timing.steps.every((x: { ms: number }) => x.ms >= 0)).toBe(true);
    // The model was told the request, the branch and the corpus, and saw every tool.
    const first = seen[0]!;
    expect(first.model).toBe("claude-sonnet-5-5");
    expect(first.effort).toBe("medium");
    expect((first.messages[0]!.content as Anthropic.TextBlockParam[])[0]!.text).toMatch(/Request main\/1 on \/pricing[\s\S]*Commit on: main[\s\S]*The corpus is at outboard\/content\//);
    expect(first.tools.map((x) => x.name)).toEqual(["list_files", "read_file", "search_files", "edit_file", "write_file", "read_page", "view_page", "inspect_element", "use_attachment", "read_link", "check_content", "bring_in_live_changes", "release_pages", "run_qa", "reply", "read_settings", "save_settings", "save_skill"]);
  });

  it("brings the live site's changes into the release it works in, and reads a file's live version", async () => {
    const { model } = scripted([
      () => [use("bring_in_live_changes", {}), use("read_file", { path: "src/pages/careers.astro", live: true })],
      (req) => {
        const [brought, live] = lastResults(req);
        expect(brought!.text).toBe("Brought in 1 file the live site changed: src/pages/careers.astro.");
        expect(live!.text).toContain("<h1>Careers</h1>");
        return [use("reply", { body: "The release has the careers page now.", state: "done" })];
      },
    ]);
    const { outboard, store } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("POST", "/outboard/api/releases", { name: "Later" })).status).toBe(201);
    await store.commit("main", [{ path: "src/pages/careers.astro", content: new TextEncoder().encode("<h1>Careers</h1>\n") }], "Careers page", { name: "Ana Ruiz", email: "ana@example.com" });
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/careers" }, anchor: null, meta: {}, body: "@claude bring in the live site's changes" });
    await outboard.idle();
    expect(dec(await store.read("outboard/later", "src/pages/careers.astro"))).toBe("<h1>Careers</h1>\n");
    expect(store.commits.map((c) => c.message)).toContain("Bring the live site’s changes into “Later”");
  });

  it("keeps a content-only request inside the corpus", async () => {
    const { model } = scripted([
      () => [use("write_file", { path: "src/pages/pricing.astro", content: "<h1>x</h1>", message: "code" })],
      (req) => {
        expect(lastResults(req)[0]).toMatchObject({ error: true });
        expect(lastResults(req)[0]!.text).toMatch(/content only/);
        return [use("reply", { body: "That needs a code change; someone who can change code can ask for it.", state: "question" })];
      },
    ]);
    const { outboard, store } = setup(model);
    const bo = await signIn(outboard, "bo@example.com");
    await bo.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude make the heading purple" });
    await outboard.idle();
    expect(dec(await store.read("main", "src/pages/pricing.astro"))).toBe("<h1>Pricing</h1>\n");
    const { body } = await bo.json("GET", "/outboard/api/threads");
    expect(body.threads[0].agent).toMatchObject({ state: "question", allow: "content" });
  });

  it("changes Outboard's settings for someone who manages Outboard: a task set up by asking, checked as Settings checks it", async () => {
    const { model, seen } = scripted([
      () => [use("read_settings", {})],
      (req) => {
        expect(JSON.parse(lastResults(req)[0]!.text)).toMatchObject({ agents: [{ id: "claude" }], tasks: [] });
        return [use("save_settings", { tasks: [{ id: "weekly-links", name: "Weekly link check", prompt: "Check every page for broken links and list what you find.", agent: "nobody" }] })];
      },
      (req) => {
        // Refused in Settings' own words: the task names an agent the site doesn't have.
        expect(lastResults(req)[0]).toMatchObject({ error: true });
        expect(lastResults(req)[0]!.text).toMatch(/no agent @nobody/);
        return [use("save_settings", { tasks: [{ id: "weekly-links", name: "Weekly link check", prompt: "Check every page for broken links and list what you find.", agent: "claude" }] })];
      },
      (req) => {
        expect(lastResults(req)[0]).toMatchObject({ error: false });
        // Its own files stay out of reach by hand, and so do people.
        return [use("write_file", { path: "outboard/users.json", content: "{}", message: "people" })];
      },
      (req) => {
        expect(lastResults(req)[0]).toMatchObject({ error: true });
        return [use("save_skill", { name: "House voice", description: "Use when writing any words for the site.", body: "Short sentences. No exclamation marks." })];
      },
      () => [use("reply", { body: "Set up: Weekly link check, in Settings › Tasks.", state: "done" })],
    ]);
    const { outboard, store } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "set up a task that checks links", about: "settings" });
    await outboard.idle();
    expect(seen[0]!.tools!.map((t) => t.name)).toEqual(expect.arrayContaining(["read_settings", "save_settings", "save_skill"]));
    // Started from Settings › Ask an agent: the message says so, and reaches the site's agent without naming it.
    expect((seen[0]!.messages[0]!.content as Anthropic.TextBlockParam[])[0]!.text).toMatch(/manages Outboard[\s\S]*started from Settings › Ask an agent/);
    expect((await cobie.json("GET", "/outboard/api/threads")).body.threads[0]).toMatchObject({ about: "settings", agent: { id: "claude", state: "done" } });
    const config = JSON.parse(dec(await store.read("main", "outboard/outboard.json")));
    // The task is the asker's, as one made in Settings is its maker's.
    expect(config.tasks).toEqual([expect.objectContaining({ id: "weekly-links", agent: "claude", owner: "cobie" })]);
    expect(JSON.parse(dec(await store.read("main", "outboard/users.json")))).toEqual(USERS);
    expect(dec(await store.read("main", ".claude/skills/house-voice/SKILL.md"))).toMatch(/Short sentences/);
  });

  it("keeps Outboard's settings from anyone who doesn't manage Outboard", async () => {
    const { model, seen } = scripted([
      () => [use("save_settings", { tasks: [] })],
      (req) => {
        expect(lastResults(req)[0]).toMatchObject({ error: true });
        return [use("reply", { body: "An admin can ask for that.", state: "question" })];
      },
    ]);
    const { outboard, store } = setup(model);
    const before = dec(await store.read("main", "outboard/outboard.json"));
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "remove every task", about: "settings" })).status).toBe(403);
    await ana.json("POST", "/outboard/api/threads", { page: { path: "/" }, anchor: null, meta: {}, body: "@claude remove every task" });
    await outboard.idle();
    expect(seen[0]!.tools!.map((t) => t.name)).not.toContain("save_settings");
    expect((seen[0]!.messages[0]!.content as Anthropic.TextBlockParam[])[0]!.text).not.toMatch(/manages Outboard/);
    expect(dec(await store.read("main", "outboard/outboard.json"))).toBe(before);
  });

  it("resolves what it's sure of, leaves the rest open, and pictures the page as the comment saw it", async () => {
    const asked: unknown[] = [];
    // Each picture differs from the last, so the change shows.
    const capturer = { capture: async (req: unknown) => (asked.push(req), new Uint8Array([...Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), asked.length])) };
    const { model } = scripted([
      () => [use("edit_file", { path: "src/pages/pricing.astro", old_text: "<h1>", new_text: '<h1 class="spaced">', message: "Space the title" })],
      () => [use("reply", { body: "Added space under the title.", state: "done", resolve: true })],
      () => [use("reply", { body: "Made the logos smaller; check the size.", state: "done" })],
    ]);
    const { outboard } = setup(model, undefined, { capturer });
    const cobie = await signIn(outboard, "cobie@example.com");
    const meta = { viewport: { width: 390, height: 844 }, scroll: { x: 0, y: 1200 }, colorScheme: "dark" };
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta, body: "@claude more space under the title" });
    await outboard.idle();
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta, body: "@claude the logos feel big" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads?status=all");
    const byNumber = (n: number) => body.threads.find((t: { number: number }) => t.number === n);
    expect(byNumber(1).resolved).toMatchObject({ by: "claude" });
    expect(byNumber(2).resolved).toBeNull();
    expect(byNumber(2).agent.state).toBe("done");
    // No screenshot asked for: the after picture is the page at the comment's own size, scroll and colour scheme.
    // Carrying the live Outboard's pass, for a release's locked preview.
    expect(asked[0]).toEqual({ url: "http://site.test/pricing", width: 390, height: 844, scroll: { x: 0, y: 1200 }, colorScheme: "dark", cookies: [{ name: "outboard_pass", value: expect.any(String) }] });
    expect(byNumber(1).comments.at(-1).attachments).toHaveLength(1);
  });

  it("won't say done when the page looks exactly as it did before its change, once", async () => {
    const shots: unknown[] = [];
    const capturer = { capture: async (req: unknown) => (shots.push(req), new Uint8Array(Buffer.from(PNG_1PX, "base64"))) };
    const { model, seen } = scripted([
      () => [use("edit_file", { path: "src/pages/pricing.astro", old_text: "<h1>", new_text: '<h1 class="spaced">', message: "Space the title" })],
      () => [use("reply", { body: "Added space above the title.", state: "done", resolve: true })],
      (req) => {
        expect(lastResults(req)[0]!.error).toBe(true);
        // The reply went out at once; its picture, taken after, showed no change.
        expect(lastResults(req)[0]!.text).toMatch(/^Your reply is posted, but the page, framed as the comment saw it, looks exactly as it did before your changes/);
        return [use("reply", { body: "The title's space is set, but it doesn't show yet: please check it.", state: "done" })];
      },
    ]);
    const { outboard } = setup(model, undefined, { capturer });
    const cobie = await signIn(outboard, "cobie@example.com");
    const meta = { viewport: { width: 1440, height: 900 }, scroll: { x: 0, y: 600 } };
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta, body: "@claude more space above the title" });
    await outboard.idle();
    expect(seen).toHaveLength(3);
    const { body } = await cobie.json("GET", "/outboard/api/threads?status=all");
    const thread = body.threads[0];
    // The first reply stands without a picture, the second says so, and the thread is open again.
    expect(thread.comments.at(-2)).toMatchObject({ kind: "agent", body: "Added space above the title." });
    expect(thread.comments.at(-2).attachments).toBeUndefined();
    expect(thread.comments.at(-1)).toMatchObject({ kind: "agent", body: "The title's space is set, but it doesn't show yet: please check it." });
    expect(thread.resolved).toBeNull();
    expect(thread.agent.state).toBe("done");
    // The before picture and both afters are the same frame: the comment's.
    expect(shots).toHaveLength(3);
    for (const shot of shots) expect(shot).toEqual({ url: "http://site.test/pricing", width: 1440, height: 900, scroll: { x: 0, y: 600 }, cookies: [{ name: "outboard_pass", value: expect.any(String) }] });
  });

  it("replies before it takes the after picture, and adds the picture to that reply", async () => {
    let n = 0;
    const whenShot: { state: string; comments: number }[] = [];
    let read: () => Promise<{ agent: { state: string }; comments: unknown[] }> = async () => ({ agent: { state: "" }, comments: [] });
    const capturer = {
      capture: async () => {
        const t = await read();
        whenShot.push({ state: t.agent.state, comments: t.comments.length });
        const png = new Uint8Array(Buffer.from(PNG_1PX, "base64"));
        if (n++ > 0) png[png.length - 1] ^= 1;
        return png;
      },
    };
    const { model } = scripted([
      () => [use("edit_file", { path: "src/pages/pricing.astro", old_text: "<h1>", new_text: '<h1 class="spaced">', message: "Space the title" })],
      (req) => {
        // Code, not the corpus: no content check with it.
        expect(lastResults(req)[0]!.text).toBe("Committed the change to src/pages/pricing.astro on main.");
        return [use("reply", { body: "Added space above the title.", state: "done", resolve: true })];
      },
    ]);
    const { outboard, store } = setup(model, undefined, { capturer });
    read = async () => JSON.parse(dec(await store.read("main", "outboard/threads/main/1.json")));
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: { viewport: { width: 1440, height: 900 } }, body: "@claude more space above the title" });
    await outboard.idle();
    // The before picture while it worked; the after one once the reply was there to read.
    expect(whenShot.at(-1)).toMatchObject({ state: "done" });
    expect(whenShot.at(-1)!.comments).toBeGreaterThan(whenShot[0]!.comments);
    expect(store.commits.map((c) => c.message).slice(-2)).toEqual(["Reply on #1", "Picture for #1"]);
    const thread = (await cobie.json("GET", "/outboard/api/threads?status=all")).body.threads[0];
    expect(thread.resolved).toMatchObject({ by: "claude" });
    expect(thread.comments.at(-1)).toMatchObject({ kind: "agent", body: "Added space above the title." });
    expect(thread.comments.at(-1).attachments).toHaveLength(1);
    // The run's time is the time to its reply; the picture is a step after it.
    expect(thread.agent.timing.steps.at(-1).step).toBe("after picture");
  });

  it("posts at once when the change shows, and inspects an element for the model", async () => {
    let n = 0;
    const capturer = {
      capture: async () => {
        const png = new Uint8Array(Buffer.from(PNG_1PX, "base64"));
        if (n++ > 0) png[png.length - 1] ^= 1;
        return png;
      },
      inspect: async (req: { url: string; selector: string; width?: number }) => ({
        url: req.url,
        matches: req.selector.includes(">") ? 0 : 1,
        stylesheets: { loaded: 2, failed: [] },
        fonts: "loaded",
        elements: req.selector.includes(">") ? [] : [{ element: "h1.spaced", text: "Pricing", box: { x: 0, y: 40, width: req.width ?? 0, height: 48 }, styles: { "margin-top": "24px" }, previous: null, next: null, parent: { element: "main", display: "block" }, rules: [".spaced { margin-top: 24px; }"] }],
      }),
    };
    const { model } = scripted([
      () => [use("edit_file", { path: "src/pages/pricing.astro", old_text: "<h1>", new_text: '<h1 class="spaced">', message: "Space the title" })],
      () => [use("inspect_element", { path: "/pricing", selector: "main > div > h1" }), use("inspect_element", { path: "/pricing", selector: "h1", properties: ["margin-top", "bad;prop"] })],
      (req) => {
        const [none, one] = lastResults(req);
        expect(none!.text).toMatch(/^0 elements match main > div > h1\./);
        expect(one!.text).toMatch(/^1 element match h1\.\nStylesheets: 2 loaded\. Fonts: loaded\.\n\n1\. h1\.spaced “Pricing”\n {3}box: 1440×48 at 0,40/);
        expect(one!.text).toContain("computed: margin-top: 24px");
        return [use("reply", { body: "Added space above the title.", state: "done", resolve: true })];
      },
    ]);
    const { outboard } = setup(model, undefined, { capturer });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: { selector: "h1", offset: { x: 0.5, y: 0.5 } }, meta: { viewport: { width: 1440, height: 900 } }, body: "@claude more space above the title" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads?status=all");
    expect(body.threads[0].resolved).toMatchObject({ by: "claude" });
  });

  it("turns a stop without a reply into a question, and leaves a session agent's queue alone", async () => {
    const { model } = scripted([() => [{ type: "text", text: "Which plan do you mean?", citations: null } as Anthropic.TextBlock]]);
    const { outboard } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude fix the plan" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    expect(body.threads[0].comments.at(-1)).toMatchObject({ kind: "question", body: "Which plan do you mean?" });

    const quiet = scripted([]);
    const other = setup(quiet.model, [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "session" }]);
    const c2 = await signIn(other.outboard, "cobie@example.com");
    await c2.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude fix it" });
    await other.outboard.idle();
    expect(quiet.seen).toHaveLength(0);
  });

  it("checks a content change on the draft's newest build with it swapped in, never waiting for its own build", async () => {
    const shots: { url: string; script?: string }[] = [];
    const { model } = scripted([
      () => [use("edit_file", { path: "outboard/content/collections/customers/harbor.json", old_text: "We cut our review cycle in half.", new_text: "Reviews take half the time.", message: "Harbor quote" })],
      () => [use("read_page", { path: "/pricing" }), use("view_page", { path: "/pricing" })],
      (req) => {
        const [read, view] = lastResults(req);
        expect(read!.text).toContain("with the content you changed swapped in");
        expect(read!.text).toContain("customers/harbor › quote: “We cut our review cycle in half.” → “Reviews take half the time.”");
        expect(view!.text).toContain("its own build is on its way");
        return [use("reply", { body: "Shorter quote.", state: "done", resolve: true })];
      },
    ]);
    const repo = mkdtempSync(join(tmpdir(), "outboard-agent-"));
    cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
    const base = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents: [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin" }] }), "outboard/content/collections/customers/harbor.json": readFileSync(join(PLAIN, "collections/customers/harbor.json"), "utf8") } });
    // The preview serves main's build; the draft's newest change hasn't built.
    const store = { ...base, switchTo: undefined, dirty: undefined, preview: async () => ({ url: "https://main-abc.preview.test", current: false, state: "building" as const }) } as typeof base;
    const siteFetch = (async (url: string | URL | Request) => {
      if (String(url).endsWith("/outboard/api/build")) return Response.json({ branch: "main", commit: "main" });
      return new Response(`<html><head><title>Pricing</title></head><body><main><h1>Plans</h1></main></body></html>`, { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const capturer = { capture: async (req: { url: string; script?: string }) => (shots.push(req), new Uint8Array(Buffer.from(PNG_1PX, "base64"))) };
    // A wait for the build would outlast the test.
    const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: model, localUrl: "http://site.test", previewWaitMs: 600_000, capturer });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude shorten Harbor's quote" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    expect(body.threads[0].agent.state).toBe("done");
    // The view, with the change swapped in by live.js; the after picture is
    // that same view, nothing committed since.
    const swapped = shots.filter((s) => s.script);
    expect(swapped.length).toBe(1);
    expect(body.threads[0].comments.at(-1).attachments).toHaveLength(1);
    expect(swapped[0]!.url).toBe("https://main-abc.preview.test/pricing");
    expect(swapped[0]!.script).toContain("https://main-abc.preview.test/outboard/live.js");
    expect(swapped[0]!.script).toContain("Reviews take half the time.");
  }, 10_000);

  it("waits for the build when a change can't show before it, as for code", async () => {
    const shots: { script?: string }[] = [];
    const { model } = scripted([
      () => [use("edit_file", { path: "outboard/content/collections/customers/harbor.json", old_text: "We cut our review cycle in half.", new_text: "Reviews take half the time.", message: "Harbor quote" })],
      () => [use("view_page", { path: "/pricing" })],
      (req) => {
        expect(lastResults(req)[0]!.text).toContain("hasn’t built yet");
        return [use("reply", { body: "Done.", state: "done" })];
      },
    ]);
    const repo = mkdtempSync(join(tmpdir(), "outboard-agent-"));
    cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
    const base = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents: [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin" }] }), "outboard/content/collections/customers/harbor.json": readFileSync(join(PLAIN, "collections/customers/harbor.json"), "utf8") } });
    const store = { ...base, switchTo: undefined, dirty: undefined, preview: async () => ({ url: "https://main-abc.preview.test", current: false, state: "building" as const }) } as typeof base;
    const siteFetch = (async (url: string | URL | Request) => (String(url).endsWith("/outboard/api/build") ? Response.json({ branch: "main", commit: "main" }) : new Response("<html><body><h1>Plans</h1></body></html>", { headers: { "content-type": "text/html" } }))) as typeof fetch;
    // The page can't show it word for word (live.js says false).
    const capturer = {
      capture: async (req: { script?: string }) => {
        shots.push(req);
        if (req.script) throw new CaptureIncomplete("not word for word");
        return new Uint8Array(Buffer.from(PNG_1PX, "base64"));
      },
    };
    const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: model, localUrl: "http://site.test", previewWaitMs: 0, capturer });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude shorten Harbor's quote" });
    await outboard.idle();
    expect(shots.some((s) => s.script)).toBe(true);
    expect(shots.some((s) => !s.script)).toBe(true);
  });

  it("waits for a commit's build once, not again for the after picture", async () => {
    const { model } = scripted([
      () => [use("edit_file", { path: "outboard/content/collections/customers/harbor.json", old_text: "We cut our review cycle in half.", new_text: "Reviews take half the time.", message: "Harbor quote" })],
      () => [use("read_page", { path: "/pricing" })],
      (req) => {
        expect(lastResults(req)[0]!.text).toContain("hasn’t built yet");
        return [use("reply", { body: "Done.", state: "done" })];
      },
    ]);
    const repo = mkdtempSync(join(tmpdir(), "outboard-agent-"));
    cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
    const base = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents: [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin" }] }), "outboard/content/collections/customers/harbor.json": readFileSync(join(PLAIN, "collections/customers/harbor.json"), "utf8") } });
    let asked = 0;
    // The draft's newest change never builds while the run goes on.
    const store = { ...base, switchTo: undefined, dirty: undefined, preview: async () => (asked++, { url: "https://main-abc.preview.test", current: false, state: "building" as const }) } as typeof base;
    // No build to swap content into, so every look waits for the build.
    const siteFetch = (async (url: string | URL | Request) => (String(url).endsWith("/outboard/api/build") ? new Response("", { status: 404 }) : new Response("<html><head><title>Pricing</title></head><body><h1>Plans</h1></body></html>", { headers: { "content-type": "text/html" } }))) as typeof fetch;
    const capturer = { capture: async () => new Uint8Array(Buffer.from(PNG_1PX, "base64")) };
    const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: model, localUrl: "http://site.test", previewWaitMs: 400, previewPollMs: 20, capturer });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude shorten Harbor's quote" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    expect(body.threads[0].agent.state).toBe("done");
    // One wait's polls (about 20), and a single look for the picture.
    expect(asked).toBeGreaterThan(5);
    expect(asked).toBeLessThan(30);
  });

  it("is told once why the draft's build failed, when the host says", async () => {
    const { model } = scripted([
      () => [use("read_page", { path: "/pricing" })],
      (req) => {
        expect(lastResults(req)[0]!.text).toMatch(/didn’t build[\s\S]*from the host’s log[\s\S]*Could not resolve "\.\/missing"/);
        return [use("read_page", { path: "/pricing" })];
      },
      (req) => {
        expect(lastResults(req)[0]!.text).toContain("didn’t build");
        expect(lastResults(req)[0]!.text).not.toContain("Could not resolve");
        return [use("reply", { body: "The build is broken.", state: "done" })];
      },
    ]);
    const repo = mkdtempSync(join(tmpdir(), "outboard-agent-"));
    cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
    const base = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents: [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin" }] }) } });
    const store = { ...base, switchTo: undefined, dirty: undefined, preview: async () => ({ url: "https://main-abc.preview.test", current: false, state: "failed" as const }), buildLog: async () => '[ERROR] Could not resolve "./missing"\n    src/pages/index.astro:3:20' } as typeof base;
    const siteFetch = (async () => new Response(`<html><head><title>Pricing</title></head><body><main><h1>Plans</h1></main></body></html>`, { headers: { "content-type": "text/html" } })) as typeof fetch;
    const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: model, localUrl: "http://site.test", previewWaitMs: 0 });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude check the pricing page" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    expect(body.threads[0].agent.state).toBe("done");
  });

  it("reads a hosted draft's pages on its preview build", async () => {
    const fetched: string[] = [];
    const { model } = scripted([
      () => [use("read_page", { path: "/pricing" })],
      (req) => {
        expect(lastResults(req)[0]!.text).toMatch(/Title: Pricing[\s\S]*hasn’t built yet/);
        return [use("reply", { body: "Read it.", state: "done" })];
      },
    ]);
    const repo = mkdtempSync(join(tmpdir(), "outboard-agent-"));
    cpSync(PLAIN, join(repo, "outboard/content"), { recursive: true });
    const base = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, agents: [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin" }] }) } });
    const store = { ...base, switchTo: undefined, dirty: undefined, preview: async () => ({ url: "https://main-abc.preview.test", current: false, state: "building" as const }) } as typeof base;
    const siteFetch = (async (url: string | URL | Request) => {
      fetched.push(String(url));
      return new Response(`<html><head><title>Pricing</title></head><body><main><h1>Plans</h1></main></body></html>`, { headers: { "content-type": "text/html" } });
    }) as typeof fetch;
    const { outboard } = testOutboard({ store, repoRoot: repo, corpus: "outboard/content", siteFetch, agentModel: model, localUrl: "http://site.test", previewWaitMs: 0 });
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude check the pricing page" });
    await outboard.idle();
    expect(fetched).toContain("https://main-abc.preview.test/pricing");
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    expect(body.threads[0].agent.state).toBe("done");
  });

  it("refuses to read what it would not list", async () => {
    const { model } = scripted([
      () => [use("read_file", { path: ".env" }), use("read_file", { path: ".outboard/secret" }), use("read_file", { path: "apps/site/.ENV.local" })],
      (req) => {
        got = lastResults(req);
        return [use("reply", { body: "I can't read those.", state: "question" })];
      },
    ]);
    let got: ReturnType<typeof lastResults> = [];
    const { outboard } = setup(model);
    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude what is in .env?" });
    await outboard.idle();
    expect(got.map((r) => r.error)).toEqual([true, true, true]);
    for (const r of got) expect(r.text).toMatch(/isn’t a file to read/);
  });

  it("works a request made while it was running", async () => {
    let cobie: Awaited<ReturnType<typeof signIn>>;
    let turns = 0;
    const model: AgentModel = async (req) => {
      turns += 1;
      // The second request lands while the first is being worked.
      if (turns === 1) await cobie.json("POST", "/outboard/api/threads/main/1/comments", { body: "@claude and the subtitle too" });
      const content = [use("reply", { body: turns === 1 ? "Headline done." : "Subtitle done.", state: "done" })];
      return { id: `m${turns}`, type: "message", role: "assistant", model: req.model, content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
    };
    const { outboard } = setup(model);
    cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude change the headline" });
    await outboard.idle();
    const { body } = await cobie.json("GET", "/outboard/api/threads");
    const said = body.threads[0].comments.filter((c: { kind: string }) => c.kind === "agent").map((c: { body: string }) => c.body);
    expect(said).toEqual(["Headline done.", "Subtitle done."]);
    expect(body.threads[0].agent.state).toBe("done");
  });
  describe("the run's record and its limits", () => {
    const PAGE = "outboard/content/pages/pricing/content.json";
    const ask = async (outboard: ReturnType<typeof setup>["outboard"], body = "@claude tidy this page") => {
      const cobie = await signIn(outboard, "cobie@example.com");
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body });
      await outboard.idle();
      return { cobie, thread: (await cobie.json("GET", "/outboard/api/threads")).body.threads[0] };
    };

    it("keeps the turns, the tokens, the tools that failed and how it ended", async () => {
      let n = 0;
      const turns: Anthropic.ContentBlock[][] = [[use("read_file", { path: "nope.txt" })], [use("reply", { body: "No such file.", state: "question" })]];
      const model: AgentModel = async (req) => ({ id: "m", type: "message", role: "assistant", model: req.model, content: turns[n++]!, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 } }) as unknown as Anthropic.Message;
      const { thread } = await ask(setup(model).outboard);
      expect(thread.agent.timing).toMatchObject({ turns: 2, usage: { input: 20, cacheRead: 200, cacheWrite: 40, output: 10 }, end: "question" });
      expect(thread.agent.timing.steps.find((x: { step: string }) => x.step === "read_file")).toMatchObject({ failed: true });
    });

    it("reads a long file in parts, by line", async () => {
      const long = Array.from({ length: 3000 }, (_, i) => `line ${i + 1} ${"x".repeat(40)}`).join("\n");
      let got: ReturnType<typeof lastResults> = [];
      const { model } = scripted([
        () => [use("read_file", { path: "long.txt" }), use("read_file", { path: "long.txt", from: 2990, to: 2992 }), use("read_file", { path: "long.txt", from: 4000 })],
        (req) => ((got = lastResults(req)), [use("reply", { body: "Read.", state: "done" })]),
      ]);
      const { outboard, store } = setup(model);
      store.put("main", "long.txt", long);
      await ask(outboard);
      expect(got[0]!.text).toMatch(/^ {3}1 {2}line 1 /);
      const through = Number(/… \(lines 1–(\d+) of 3000; read on with from: (\d+)\)$/.exec(got[0]!.text)?.[1]);
      expect(through).toBeGreaterThan(1000);
      expect(got[0]!.text).toContain(`read on with from: ${through + 1}`);
      expect(got[1]!.text).toBe(`2990  line 2990 ${"x".repeat(40)}\n2991  line 2991 ${"x".repeat(40)}\n2992  line 2992 ${"x".repeat(40)}\n… (lines 2990–2992 of 3000)`);
      expect(got[2]).toMatchObject({ error: true, text: expect.stringMatching(/has 3000 lines/) });
    });

    it("runs reads asked for together side by side, and anything else in turn", async () => {
      let open = 0;
      let most = 0;
      const { model } = scripted([
        () => [use("read_page", { path: "/pricing" }), use("read_page", { path: "/" }), use("read_page", { path: "/about" })],
        () => [use("reply", { body: "Read.", state: "done" })],
      ]);
      const siteFetch = (async () => {
        most = Math.max(most, ++open);
        await new Promise((r) => setTimeout(r, 20));
        open--;
        return new Response("<html><head><title>P</title></head><body><p>Hi</p></body></html>", { headers: { "content-type": "text/html" } });
      }) as typeof fetch;
      await ask(setup(model, undefined, { siteFetch }).outboard);
      expect(most).toBe(3);
    });

    it("says so when one call is made over and over, and stops the run at the fifth", async () => {
      const said: string[] = [];
      const again = (req: Parameters<AgentModel>[0]) => (said.push(lastResults(req)[0]!.text), [use("read_file", { path: PAGE })]);
      const { model, seen } = scripted([() => [use("read_file", { path: PAGE })], again, again, again, again, again, again]);
      const { thread } = await ask(setup(model).outboard);
      expect(seen).toHaveLength(5);
      expect(said[2]).toMatch(/exact call 3 times in a row/);
      expect(thread.comments.at(-1)).toMatchObject({ kind: "question", body: expect.stringMatching(/stuck repeating one step/) });
      expect(thread.agent.timing.end).toBe("loop");
    });

    it("stops at the most tokens a request may use, and when the conversation outgrows the model", async () => {
      const big: AgentModel = async (req) => ({ id: "m", type: "message", role: "assistant", model: req.model, content: [use("list_files", { dir: `d${Math.random()}` })], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 2_000_000, output_tokens: 1 } }) as unknown as Anthropic.Message;
      const spent = await ask(setup(big).outboard);
      expect(spent.thread.agent.timing).toMatchObject({ turns: 2, end: "budget" });
      expect(spent.thread.comments.at(-1).body).toMatch(/more reading and writing than one request may use/);

      const long: AgentModel = async () => Promise.reject(new Error("400 invalid_request_error: prompt is too long: 1200000 tokens > 1000000 maximum"));
      const over = await ask(setup(long).outboard);
      expect(over.thread.agent.timing.end).toBe("context");
      expect(over.thread.comments.at(-1).body).toMatch(/longer than I can read in one go/);
    });

    it("tells a later run what the thread's requests already committed on its draft", async () => {
      const { model, seen } = scripted([
        () => [use("edit_file", { path: PAGE, old_text: '"title": "Pricing"', new_text: '"title": "Plans"', message: "Page title: Plans" })],
        () => [use("reply", { body: "Renamed.", state: "done" })],
        () => [use("reply", { body: "Nothing more to do.", state: "done" })],
      ]);
      const { outboard } = setup(model);
      const cobie = await signIn(outboard, "cobie@example.com");
      await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude call this page Plans" });
      await outboard.idle();
      const scope = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0].scope;
      await cobie.json("POST", `/outboard/api/threads/${scope}/1/comments`, { body: "@claude anything else to do?" });
      await outboard.idle();
      const text = (req: Parameters<AgentModel>[0]) => (req.messages[0]!.content as Anthropic.TextBlockParam[])[0]!.text;
      expect(text(seen[0]!)).not.toMatch(/Already committed/);
      expect(text(seen[2]!)).toMatch(/Already committed on outboard\/spring for this thread, oldest first[^\n]*\n- Page title: Plans \(#1\) — Claude\n/);
    });

    it("stops a run at its next turn when someone asks, and a request not yet started at once", async () => {
      let cobie: Awaited<ReturnType<typeof signIn>>;
      let n = 0;
      const model: AgentModel = async (req) => {
        // Stopped while the first turn's tool runs: the second turn's answer is never acted on.
        if (++n === 1) return { id: "m1", type: "message", role: "assistant", model: req.model, content: [use("edit_file", { path: PAGE, old_text: '"title": "Pricing"', new_text: '"title": "Plans"', message: "Page title: Plans" })], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
        const stopped = await cobie.json("PATCH", "/outboard/api/threads/main/1", { agent: "stop" });
        expect(stopped.body.agent).toMatchObject({ state: "working", stopped: { by: "cobie" } });
        return { id: "m2", type: "message", role: "assistant", model: req.model, content: [use("write_file", { path: "never.txt", content: "x", message: "Never" })], stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message;
      };
      const { outboard, store } = setup(model);
      cobie = await signIn(outboard, "cobie@example.com");
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude rename this page and then a lot more" });
      await outboard.idle();
      // Asked again before a write: the second turn's file is never written.
      const thread = (await cobie.json("GET", "/outboard/api/threads")).body.threads[0];
      expect(n).toBe(2);
      expect(await store.read("main", "never.txt")).toBeNull();
      expect(thread.agent).toMatchObject({ state: "done", timing: { end: "stopped" } });
      expect(thread.comments.at(-1).body).toMatch(/^Stopped, as @cobie asked\. What I’d changed so far is on the draft\./);
      expect(store.commits.map((c) => c.message)).toContain("Stop Claude on #1");

      // Not yet started: over at once, and never run. A commenter who may ask may stop; nothing to stop changes nothing.
      const jobs: unknown[] = [];
      const quiet = scripted([]);
      const waiting = setup(quiet.model, undefined, { agentDispatch: async (job) => void jobs.push(job) });
      const ana = await signIn(waiting.outboard, "ana@example.com");
      await ana.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude tidy this page" });
      await waiting.outboard.idle();
      const over = await ana.json("PATCH", "/outboard/api/threads/main/1", { agent: "stop" });
      expect(over.body.agent).toMatchObject({ state: "done", stopped: { by: "ana" } });
      await waiting.outboard.work("main/1");
      expect(quiet.seen).toHaveLength(0);
      const commits = waiting.store.commits.length;
      await ana.json("PATCH", "/outboard/api/threads/main/1", { agent: "stop" });
      expect(waiting.store.commits).toHaveLength(commits);
    });

    it("lets a run its host tries again take its thread back at once, and no other run", async () => {
      const { model } = scripted([() => [use("reply", { body: "Done after all.", state: "done" })]]);
      const jobs: { thread: string; sent?: number }[] = [];
      const { outboard, store } = setup(model, undefined, { agentDispatch: async (job) => void jobs.push(job) });
      const cobie = await signIn(outboard, "cobie@example.com");
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude tidy this page" });
      await outboard.idle();
      // The run started and its host stopped it: the thread is left working, in its name.
      const file = "outboard/threads/main/1.json";
      const left = JSON.parse(dec(await store.read("main", file)));
      store.put("main", file, JSON.stringify({ ...left, agent: { ...left.agent, state: "working", updatedAt: new Date().toISOString(), run: "1000" } }));
      const state = async () => (await cobie.json("GET", "/outboard/api/threads")).body.threads[0].agent;
      await outboard.work("main/1", undefined, 2000);
      expect((await state()).state).toBe("working");
      await outboard.work("main/1", undefined, 1000);
      expect(await state()).toMatchObject({ state: "done" });
    });
  });

  describe("several at once", () => {
    const AGENTS = [{ id: "claude", name: "Claude", context: "You edit the test site.", skills: [], runtime: "builtin", quickModel: "off" }];
    const FILE = "outboard/content/pages/pricing/content.json";
    const reply = (req: Parameters<AgentModel>[0], content: Anthropic.ContentBlock[]) => ({ id: "m", type: "message", role: "assistant", model: req.model, content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } }) as unknown as Anthropic.Message;
    const asked = (req: Parameters<AgentModel>[0]) => JSON.stringify(req.messages[0]);
    const pin = (path: string) => ({ selector: "h2", offset: { x: 0.5, y: 0.5 }, field: { entry: "pages/pricing", path } });

    it("works comments on different elements side by side, and both changes to one file land", async () => {
      let started = 0;
      const results: { error: boolean; text: string }[] = [];
      let both: () => void = () => {};
      const together = new Promise<void>((resolve) => (both = resolve));
      const model: AgentModel = async (req) => {
        const plans = asked(req).includes("rename Plans");
        if (req.messages.length === 1) {
          if (++started === 2) both();
          // Each waits for the other to start: one at a time would never get here.
          await Promise.race([together, new Promise((_, reject) => setTimeout(() => reject(new Error("ran one at a time")), 5000))]);
          return reply(req, [plans ? use("edit_file", { path: FILE, old_text: '"title": "Plans"', new_text: '"title": "Our plans"', message: "Plans" }) : use("edit_file", { path: FILE, old_text: '"title": "Team"', new_text: '"title": "Teams"', message: "Team" })]);
        }
        if (req.messages.length === 3) results.push(lastResults(req)[0]!);
        return reply(req, [use("reply", { body: plans ? "Renamed the section." : "Renamed the plan.", state: "done" })]);
      };
      const { outboard, store } = setup(model, AGENTS);
      const cobie = await signIn(outboard, "cobie@example.com");
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: pin("b.plans.title"), meta: {}, body: "@claude rename Plans" });
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: pin("b.plan-team.title"), meta: {}, body: "@claude rename Team" });
      await outboard.idle();
      expect(started).toBe(2);
      expect(results.map((r) => r.error)).toEqual([false, false]);
      const text = dec(await store.read("main", FILE));
      expect(text).toContain('"title": "Our plans"');
      expect(text).toContain('"title": "Teams"');
      const { body } = await cobie.json("GET", "/outboard/api/threads");
      expect(body.threads.map((t: { agent: { state: string } }) => t.agent.state)).toEqual(["done", "done"]);
    });

    it("has comments on the same element take turns, the second seeing the first's change", async () => {
      let release: () => void = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      const order: string[] = [];
      const model: AgentModel = async (req) => {
        const first = asked(req).includes("make it Our plans");
        if (req.messages.length === 1) {
          order.push(first ? "first" : "second");
          if (first) await held;
          // The second reads the file as the first left it.
          return reply(req, [first ? use("edit_file", { path: FILE, old_text: '"title": "Plans"', new_text: '"title": "Our plans"', message: "Plans" }) : use("edit_file", { path: FILE, old_text: '"title": "Our plans"', new_text: '"title": "All our plans"', message: "Plans again" })]);
        }
        if (req.messages.length === 3) expect(lastResults(req)[0]).toMatchObject({ error: false });
        return reply(req, [use("reply", { body: "Done.", state: "done" })]);
      };
      const { outboard, store } = setup(model, AGENTS);
      const cobie = await signIn(outboard, "cobie@example.com");
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: pin("b.plans.title"), meta: {}, body: "@claude make it Our plans" });
      await new Promise((r) => setTimeout(r, 50));
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: pin("b.plans.title"), meta: {}, body: "@claude then All our plans" });
      await new Promise((r) => setTimeout(r, 50));
      const { body: during } = await cobie.json("GET", "/outboard/api/threads");
      expect(during.threads.map((t: { number: number; agent: { state: string } }) => [t.number, t.agent.state])).toEqual([[1, "working"], [2, "queued"]]);
      expect(order).toEqual(["first"]);
      release();
      await outboard.idle();
      expect(order).toEqual(["first", "second"]);
      expect(dec(await store.read("main", FILE))).toContain('"title": "All our plans"');
      const { body } = await cobie.json("GET", "/outboard/api/threads");
      expect(body.threads.map((t: { agent: { state: string } }) => t.agent.state)).toEqual(["done", "done"]);
    });

    it("tells the model when a file it read was changed by another run before it wrote", async () => {
      const { model } = scripted([
        () => [use("read_file", { path: FILE })],
        async () => [use("write_file", { path: FILE, content: "{}", message: "Rewrite" })],
        (req) => {
          expect(lastResults(req)[0]).toMatchObject({ error: true, text: expect.stringMatching(/changed while you worked/) });
          return [use("reply", { body: "Done.", state: "done" })];
        },
      ]);
      // Another run commits between this run's read and its write.
      let reads = 0;
      const wrapped: AgentModel = async (req) => {
        if (++reads === 2) await store.commit("main", [{ path: FILE, content: new TextEncoder().encode('{"other":true}') }], "Other run", { name: "Claude", email: "c@x" });
        return model(req);
      };
      const { outboard, store } = setup(wrapped, AGENTS);
      const cobie = await signIn(outboard, "cobie@example.com");
      await cobie.json("POST", "/outboard/api/threads", { page: { path: "/pricing" }, anchor: null, meta: {}, body: "@claude rewrite the page" });
      await outboard.idle();
      expect(dec(await store.read("main", FILE))).toBe('{"other":true}');
    });
  });
});
