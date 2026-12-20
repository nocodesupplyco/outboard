// The agent, measured: every case in ./cases.ts put to the built-in agent
// as a person would ask it, on a site held in memory, with the real
// writer. Nothing is scripted and nothing leaves the machine but the
// model's own calls.
//
//   ANTHROPIC_API_KEY=… pnpm eval:agent                 every case
//   ANTHROPIC_API_KEY=… pnpm eval:agent -t headline      the cases a name matches
//   OUTBOARD_EVAL_DRY=1 pnpm eval:agent                  no key: a stand-in model, to check the runner
//
// Each run prints a table and writes evals/runs/<time>.json: per case,
// whether it passed and why not, how long it took, the model's turns and
// tokens, what they cost at the writer's list price, how the run ended and
// which tools failed. Compare two runs' files to see what a change to the
// agent did. OUTBOARD_WRITER picks another model, as it does anywhere.
//
// What this doesn't measure yet: pictures. No browser runs here, so
// view_page and inspect_element answer that they aren't available, as on
// a server without one, and the agent checks its work with read_page.

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { writer } from "@nocodesupplyco/outboard-models";
import type { Anthropic } from "@nocodesupplyco/outboard-models/writer";
import { type AgentModel, writerModel } from "../src/server/agent.js";
import { CaptureUnavailable } from "../src/server/capture.js";
import { memoryStore, type MemoryStore } from "../src/server/store.js";
import type { AgentTiming } from "../src/server/types.js";
import { CONFIG, signIn, testOutboard, USERS } from "../test/helpers.js";
import { CASES, type Case, type Outcome } from "./cases.js";
import { corpusFiles, PLAIN_SITE, plainFile, renderCorpusPage } from "./site.js";

const DRY = process.env["OUTBOARD_EVAL_DRY"] === "1";
const real = DRY ? null : writerModel();
/** A stand-in that asks a question at once: the runner's own check. */
const standIn: AgentModel = async (req) => {
  const quick = req.tools.some((t) => t.name === "hand_off");
  const content = [{ type: "tool_use", id: "t1", name: quick ? "hand_off" : "reply", input: quick ? { why: "A stand-in." } : { body: "A stand-in model: what would you like changed?", state: "question" } }];
  return { id: "m", type: "message", role: "assistant", model: req.model ?? "stand-in", content, stop_reason: "tool_use", stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } as unknown as Anthropic.Message;
};
const model = real ?? (DRY ? standIn : null);

/** List prices per million tokens: fresh input, cache write, cache read, output. An estimate, for comparing runs. */
const PRICES: [RegExp, [number, number, number, number]][] = [
  [/^claude-sonnet-5-5/, [2, 2.5, 0.1, 10]],
  [/^claude-opus-5-5/, [4, 5, 0.2, 20]],
  [/^claude-haiku-5-5/, [0.1, 0.125, 0.01, 0.5]],
];
function cost(name: string, u: NonNullable<AgentTiming["usage"]>): number | null {
  const p = PRICES.find(([re]) => re.test(name))?.[1];
  return p ? (u.input * p[0] + u.cacheWrite * p[1] + u.cacheRead * p[2] + u.output * p[3]) / 1e6 : null;
}

interface Row {
  id: string;
  what: string;
  pass: boolean;
  why: string | null;
  ms: number;
  path: "quick" | "full";
  turns: number;
  usage: AgentTiming["usage"] | null;
  cost: number | null;
  end: string;
  failed: string[];
  changed: string[];
  reply: string;
}
const rows: Row[] = [];
const dec = new TextDecoder();

async function filesOf(store: MemoryStore): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const path of await store.tree("main", "")) {
    if (path.startsWith("outboard/threads/")) continue;
    const bytes = await store.read("main", path);
    if (bytes) out[path] = dec.decode(bytes);
  }
  return out;
}

// The tests' sign-in listens to the console for a moment, so cases sign in one at a time.
let signingIn: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(work: () => Promise<T>): Promise<T> => {
  const next = signingIn.then(work, work);
  signingIn = next.catch(() => undefined);
  return next;
};

async function runCase(c: Case, agentModel: AgentModel): Promise<Row> {
  const agents = [{ id: "claude", name: "Claude", context: "", skills: [], runtime: "builtin" }];
  const site = c.site === "plain" ? PLAIN_SITE : corpusFiles();
  const store = memoryStore({ files: { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify({ ...CONFIG, site: { ...CONFIG.site, name: c.site === "plain" ? "Harbor Coffee" : "Fieldnote" }, agents }), ...site } });
  const read = async (path: string) => {
    const bytes = await store.read("main", path);
    return bytes ? dec.decode(bytes) : null;
  };
  // The site, served from the draft as it is now.
  const siteFetch = (async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const html = (body: string | null) => (body === null ? new Response("Not found", { status: 404 }) : new Response(body, { headers: { "content-type": url.pathname.endsWith(".css") ? "text/css" : "text/html" } }));
    if (c.site === "plain") return html(await read(plainFile(url.pathname)));
    const entry = url.pathname === "/" ? "pages/home" : `pages${url.pathname.replace(/\/$/, "")}`;
    const [doc, claims] = [await read(`outboard/content/${entry}/content.json`), await read("outboard/content/claims/claims.json")];
    return html(doc ? renderCorpusPage(entry, JSON.parse(doc), JSON.parse(claims ?? '{"claims":[]}').claims) : null);
  }) as typeof fetch;
  const noBrowser = { capture: async () => Promise.reject(new CaptureUnavailable()) };
  const { outboard } = testOutboard({ store, siteFetch, agentModel, localUrl: "http://site.test", capturer: noBrowser, ...(c.site === "plain" ? { pagesDir: "www" } : { corpus: "outboard/content" }) });

  const before = await filesOf(store);
  const person = await oneAtATime(() => signIn(outboard, c.as ?? "cobie@example.com"));
  const began = Date.now();
  const posted = await person.json("POST", "/outboard/api/threads", { page: { path: c.page }, anchor: c.anchor ?? null, meta: {}, body: c.ask });
  if (posted.status !== 201) throw new Error(`Couldn't post ${c.id}: ${posted.status} ${JSON.stringify(posted.body)}`);
  await outboard.idle();
  const first = (await person.json("GET", "/outboard/api/threads")).body.threads[0];
  const timings: AgentTiming[] = first.agent?.timing ? [first.agent.timing] : [];
  if (c.then) {
    await person.json("POST", `/outboard/api/threads/${first.scope}/${first.number}/comments`, { body: c.then });
    await outboard.idle();
  }
  const ms = Date.now() - began;
  const thread = (await person.json("GET", "/outboard/api/threads?resolved=1")).body.threads.find((t: { number: number }) => t.number === first.number) ?? first;
  if (c.then && thread.agent?.timing) timings.push(thread.agent.timing);

  const files = await filesOf(store);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(files)])].filter((p) => before[p] !== files[p]).sort();
  const said = thread.comments.filter((x: { kind?: string }) => x.kind === "agent" || x.kind === "question");
  const outcome: Outcome = { before, files, changed, state: thread.agent?.state ?? "none", reply: said.at(-1)?.body ?? "", resolved: !!thread.resolved };
  const why = c.check(outcome);
  const usage = timings.some((t) => t.usage) ? timings.reduce((sum, t) => ({ input: sum.input + (t.usage?.input ?? 0), cacheRead: sum.cacheRead + (t.usage?.cacheRead ?? 0), cacheWrite: sum.cacheWrite + (t.usage?.cacheWrite ?? 0), output: sum.output + (t.usage?.output ?? 0) }), { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }) : null;
  const steps = timings.flatMap((t) => t.steps);
  return {
    id: c.id,
    what: c.what,
    pass: why === null,
    why,
    ms,
    path: steps.some((s) => s.step === "quick turn") && !steps.some((s) => s.step === "model") ? "quick" : "full",
    turns: timings.reduce((n, t) => n + (t.turns ?? 0), 0),
    usage,
    cost: usage ? cost(writer().model, usage) : null,
    end: timings.at(-1)?.end ?? outcome.state,
    failed: steps.filter((s) => s.failed).map((s) => s.step),
    changed,
    reply: outcome.reply,
  };
}

describe.skipIf(!model)("the agent, measured", () => {
  for (const c of CASES) {
    it.concurrent(c.id, async () => {
      const row = await runCase(c, model!);
      rows.push(row);
      // A stand-in model passes nothing: it only shows the runner reaches a reply.
      if (DRY) expect(row.reply).not.toBe("");
      else expect(row.why, `${c.what}: ${row.why}\nIts reply: ${row.reply}`).toBeNull();
    });
  }

  afterAll(() => {
    if (rows.length === 0) return;
    rows.sort((a, b) => CASES.findIndex((c) => c.id === a.id) - CASES.findIndex((c) => c.id === b.id));
    const passed = rows.filter((r) => r.pass).length;
    const total = (pick: (r: Row) => number) => rows.reduce((n, r) => n + pick(r), 0);
    const median = [...rows].sort((a, b) => a.ms - b.ms)[Math.floor(rows.length / 2)]!.ms;
    const spent = rows.some((r) => r.cost !== null) ? total((r) => r.cost ?? 0) : null;
    const summary = { at: new Date().toISOString(), model: DRY ? "stand-in" : writer().model, cases: rows.length, passed, medianMs: median, turns: total((r) => r.turns), tokens: total((r) => (r.usage ? r.usage.input + r.usage.cacheRead + r.usage.cacheWrite + r.usage.output : 0)), cost: spent };
    const dir = fileURLToPath(new URL("./runs/", import.meta.url));
    mkdirSync(dir, { recursive: true });
    const file = `${dir}${summary.at.replace(/[:.]/g, "-")}.json`;
    writeFileSync(file, `${JSON.stringify({ summary, rows }, null, 2)}\n`);
    const pad = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n));
    const lines = rows.map((r) => `${r.pass ? "pass" : "FAIL"}  ${pad(r.id, 16)} ${pad(r.path, 6)} ${String(r.turns).padStart(3)} turns ${(r.ms / 1000).toFixed(1).padStart(6)}s ${r.cost === null ? "" : `$${r.cost.toFixed(3)} `}${pad(r.end, 9)}${r.failed.length ? ` failed: ${r.failed.join(", ")}` : ""}${r.why ? `\n      ${r.why}` : ""}`);
    process.stdout.write(`\n${lines.join("\n")}\n\n${passed} of ${rows.length} passed on ${summary.model}. Median ${(median / 1000).toFixed(1)}s, ${summary.turns} turns${spent === null ? "" : `, about $${spent.toFixed(2)}`}.\n${file}\n`);
  });
});

if (!model) process.stdout.write("\nNo writer key: set ANTHROPIC_API_KEY to measure the agent, or OUTBOARD_EVAL_DRY=1 to check the runner with a stand-in.\n");
