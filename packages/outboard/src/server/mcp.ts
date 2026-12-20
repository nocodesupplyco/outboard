// Outboard over MCP (contracts §5): an agent's queue, or a person's tools.
// Streamable HTTP, stateless, hand-rolled. Every POST is one
// JSON-RPC message; every answer is plain JSON; notifications and responses
// get 202; GET gets 405. The official SDK client checks this in a test,
// never at runtime.

import { runtimeOf } from "./agent.js";
import type { AgentPayload } from "./auth.js";
import { BodyTooLarge, requestText } from "./body.js";
import { CaptureUnavailable, type Capturer, type CaptureRequest } from "./capture.js";
import { agentAuthor, HttpError, type OutboardService, type ReleasePage } from "./service.js";
import { attachmentName, decodeBase64Image, ImageError, sniffImage } from "./screenshots.js";
import { createReview, parseReview, reviewGuidance, reviewMessages, ReviewError } from "./review.js";
import { followUpGuidance, HANDOFF_WORDS } from "./triggers.js";
import { agentReply, agentStart, OPTIONS_HELP, replyOptions, chatGuidance, commitMessages, excerpt, isChat, nextCommentId, parseThreadId, type AgentReplyState } from "./threads.js";
import type { AgentConfig, Thread } from "./types.js";
import { VERSION } from "./version.js";
import { extOf, fileLabel, fileType } from "./attachments.js";
import { findLinks, googleExport, readLink } from "./links.js";
import { officeText } from "./office.js";

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const LATEST_PROTOCOL = PROTOCOL_VERSIONS[0];
export const SERVER_INFO = { name: "outboard", title: "Outboard", version: VERSION };

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

export interface McpDeps {
  service: OutboardService;
  capturer: Capturer;
  /** Where page paths resolve: the site's URL, else the request's origin. */
  siteUrl: (req: Request) => Promise<string>;
  /** Where captures resolve a path: the server itself when it serves the site, else the site. */
  captureUrl: (req: Request) => Promise<string>;
  /** Every page in a scope's release. */
  releasePages?: (scope: string) => Promise<ReleasePage[]>;
  /** Whether an address is the site's own — the site, this server, the live
   *  Outboard or a draft's preview — and so may be captured. */
  capturable?: (url: string) => Promise<boolean>;
  /** QA mode's own run, as an agent asks for it: its report in words. */
  qa?: (scope: string, target: "release" | { path: string }, agent: AgentConfig) => Promise<string>;
  /** The content check's findings for a scope, in words. */
  formatting?: (scope: string) => Promise<string>;
}

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

/** The files people attached to a thread, for an agent or a person's
 *  Claude: each by its stored name, the name it was attached as, its type and
 *  where it sits in the repository (`git show <branch>:<path>` copies it);
 *  pictures come along as images, text files as text, an Office file as its
 *  words, PDFs and other documents by path; a Google Docs, Sheets
 *  or Slides link in the comments comes along read, as it exports. */
export async function attachedFiles(service: OutboardService, thread: Thread, fetcher: typeof fetch = fetch): Promise<{ files: { file: string; name: string; type: string; by: string; path: string; branch: string }[]; content: Content[] }> {
  const files: { file: string; name: string; type: string; by: string; path: string; branch: string }[] = [];
  const content: Content[] = [];
  const branch = await service.requireBranch(thread.scope);
  let images = 0;
  for (const c of thread.comments) {
    if (c.kind === "agent" || c.kind === "system") continue;
    for (const file of c.attachments ?? []) {
      const type = fileType(file);
      if (!type) continue;
      files.push({ file, name: fileLabel(file), type: type.type, by: c.author, path: service.filePath(thread.scope, file), branch });
      if (type.kind !== "image" && type.kind !== "text" && type.kind !== "office") continue;
      const bytes = await service.readFile(thread.scope, file).catch(() => null);
      if (!bytes) continue;
      if (type.kind === "image" && images < 8 && bytes.length <= 5 * 1024 * 1024 && type.type !== "image/avif") {
        images++;
        content.push(text(`${file} (${fileLabel(file)}, from ${c.author}):`), { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: type.type });
      } else if (type.kind === "text") content.push(text(`${file} (${fileLabel(file)}, from ${c.author}):\n\n${new TextDecoder().decode(bytes.subarray(0, 40_000))}`));
      else if (type.kind === "office") {
        const words = await officeText(bytes, extOf(file)).catch(() => null);
        if (words !== null) content.push(text(`${file} (${fileLabel(file)}, from ${c.author}), its text:\n\n${words}`));
      }
    }
  }
  const google = [...new Set(thread.comments.filter((c) => c.kind !== "agent" && c.kind !== "system").flatMap((c) => findLinks(c.body)).filter((l) => googleExport(l)))].slice(0, 3);
  for (const read of await Promise.all(google.map((l) => readLink(l, fetcher)))) {
    if (!read.ok) content.push(text(`Link ${read.url} couldn’t be read: ${read.error}`));
    else if (read.kind === "text") content.push(text(`Link ${read.url}${read.title ? ` (${read.title})` : ""}:\n\n${read.text}`));
    else if (read.kind === "image") content.push(text(`Link ${read.url}:`), { type: "image", data: Buffer.from(read.bytes).toString("base64"), mimeType: read.type });
    else content.push(text(`Link ${read.url} is a PDF${read.title ? ` (${read.title})` : ""}; fetch it to read it.`));
  }
  return { files, content };
}
export interface ToolResult {
  content: Content[];
  isError?: boolean;
}

/** A tool's failure, said to the model as the tool's result. */
export class ToolError extends Error {}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const rpcError = (id: JsonRpcRequest["id"], code: number, message: string, status = 200) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);

export const TOOLS = [
  {
    name: "queue",
    title: "Queue",
    description: "Threads waiting on you (agent state `queued`), oldest first: the thread id, page, an excerpt and who asked. Work them one at a time with get_request → start → change the code or corpus → reply.",
    inputSchema: { type: "object", properties: { scope: { type: "string", description: "A release slug or `main`. Default: the scope your token serves (every scope for `*`)." } }, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_request",
    title: "Get request",
    description: "The whole thread for one request: every comment (a person's `ref` points at an element on a page, anchored as a comment is, its screenshot that comment's last file), the page URL, the anchor (CSS selector, source file and line, corpus entry and field when marked), browser metadata, the page's problems when the comment was made (`meta.problems`: errors, console.error calls, failed requests and broken images, secrets taken out), the branch to commit on, and the commenter's screenshot as an image; `files` lists what people attached, pictures, text files and Office files' words following as content, and Google Docs, Sheets and Slides linked in the comments read as they export.",
    inputSchema: { type: "object", properties: { thread: { type: "string", description: "Thread id, `<scope>/<n>`, e.g. `main/3`." } }, required: ["thread"], additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: "start",
    title: "Start",
    description: "Mark a thread as being worked on (state `working`), so people see you picked it up.",
    inputSchema: { type: "object", properties: { thread: { type: "string" } }, required: ["thread"], additionalProperties: false },
  },
  {
    name: "reply",
    title: "Reply",
    description: "Post your comment on a thread. state `done` when the change is committed (say what changed, in plain words), `question` to ask the people in the thread, `progress` for an update while still working. Attach a screenshot of the result: `{ url, selector? }` captures the live page, `{ data }` takes a base64 PNG or WebP. `resolve: true` with `done` resolves the thread: only when the request was clear and you saw the change do what was asked.",
    inputSchema: {
      type: "object",
      properties: {
        thread: { type: "string" },
        body: { type: "string", description: "Markdown." },
        state: { type: "string", enum: ["done", "question", "progress"] },
        options: { type: "array", items: { type: "string" }, description: OPTIONS_HELP },
        screenshot: {
          type: "object",
          properties: {
            url: { type: "string" },
            selector: { type: "string" },
            data: { type: "string", description: "Base64 PNG or WebP." },
          },
          additionalProperties: false,
        },
        resolve: { type: "boolean", description: "With `done`: true when the request was clear and you saw the change on the page do what was asked; leave it out when someone should check it (a judgement call, an assumption, a result you couldn't see)." },
      },
      required: ["thread", "body", "state"],
      additionalProperties: false,
    },
  },
  {
    name: "release_pages",
    title: "Release pages",
    description: "The pages in a release: those it changed, those commented on in it, and those added by hand (what Outboard's Pages lists first and its canvas shows). `add` puts pages in the release before anything changes on them; `remove` takes hand-added ones out. A page the release changed or was commented on stays in it.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", description: "A release slug, or `main` for general updates on a hosted site. Default: the scope your token serves." },
        add: { type: "array", items: { type: "string" }, maxItems: 50, description: "Page paths, e.g. `/pricing`." },
        remove: { type: "array", items: { type: "string" }, maxItems: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "check_formatting",
    title: "Check content formatting",
    description: "The content check, exactly as Outboard runs it for the inbox: how the site's Markdown entries are written. It lists entries whose body is HTML, pictures with no alt text, markup another editor left behind, blocks the content editor keeps as written and HTML that doesn't close, each with its files and its guideline. It reads and files nothing. Use it before and after fixing a formatting finding, to see what is left.",
    inputSchema: {
      type: "object",
      properties: { scope: { type: "string", description: "`main` for the whole site; a release's slug for the entries that release changed. Default: the scope your token serves." } },
      additionalProperties: false,
    },
  },
  {
    name: "run_qa",
    title: "Run QA",
    description: "Run QA, exactly as the QA sheet does: check one page, or every page a release changed or was commented on, as a visitor gets it, for broken links and images, a missing title or description, images with no text alternative, headings, words typed twice and spelling. Each problem is filed as its own comment from you, pinned where it is (never twice). Use it when a request asks you to QA, proofread or check pages for problems; then reply with what it found.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "One page, like /pricing: the thread's page when asked to QA \"this page\"." },
        release: { type: "boolean", description: "true for every page in the release." },
        scope: { type: "string", description: "The thread's scope: a release slug or `main`. Default: the scope your token serves." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "post_review",
    title: "Post for review",
    description:
      "Put something in front of people to review, in their Outboard inbox: a finding, a proposal — anything that needs a person's eyes and a decision, beyond replying to a comment. It reads by its blocks; its actions are the buttons. An `agent` action, when chosen, posts its `ask` on the item as that person, mentioning you, which queues the work for you like any request. Post the same `key` again to update an open item rather than file another.",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", description: "What it is, namespaced: `seo.finding`, `content.proposal`." },
        title: { type: "string", description: "One line: what it is." },
        summary: { type: "string", description: "Your own words about it, Markdown: the item's first comment. Default: the title." },
        key: { type: "string", description: "Your id for it, so posting again updates it." },
        to: { type: "array", items: { type: "string" }, description: "Handles and role names it is for. Default: everyone." },
        page: { type: "string", description: "The page it's about, e.g. `/pricing`." },
        scope: { type: "string", description: "`main` or a release slug. Default: your token's scope, `main` for `*`." },
        blocks: {
          type: "array",
          maxItems: 40,
          description:
            "The detail, in order. `{kind:\"text\",text}` Markdown; `{kind:\"quote\",text,cite?}`; `{kind:\"diff\",label?,before,after}` words before and after; `{kind:\"list\",items:[…]}`; `{kind:\"facts\",items:[{label,value}]}`; `{kind:\"changes\",scope,thread?}` a release's changes, or one request's.",
          items: { type: "object" },
        },
        actions: {
          type: "array",
          maxItems: 6,
          description:
            "Buttons, primary first. `{kind:\"agent\",label,ask,agent?}` decides and asks an agent (default: you) to do `ask`; `{kind:\"dismiss\",label?}` decides and resolves; `{kind:\"page\",path,label?}`; `{kind:\"thread\",thread,label?}`; `{kind:\"link\",href,label}`. Labels are short and in sentence case (\"Write it\", \"Not now\").",
          items: { type: "object" },
        },
        data: { type: "object", description: "Anything a renderer for this type reads; stored as given." },
      },
      required: ["type", "title"],
      additionalProperties: false,
    },
  },
  {
    name: "capture",
    title: "Capture",
    description: "A screenshot of a page (Playwright, when installed on the Outboard server). A path resolves against the site's URL. Pass the thread's `colorScheme` so it renders as the commenter saw it.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, selector: { type: "string" }, width: { type: "number" }, height: { type: "number" }, colorScheme: { type: "string", enum: ["light", "dark"], description: "The thread's `colorScheme`, so the picture matches the commenter's." } },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
];

export const WORK_QUEUE_PROMPT = `You are working the Outboard queue: comments people left on the live site that mention you, and later replies in threads you were asked into (once asked, you follow a thread: the newest person's comment is the request, the rest is context).

For each request, oldest first:
1. Call \`queue\`, then \`get_request\` on the first thread. Read every comment, look at the screenshot and any \`files\` people attached (context, or the very thing to use: \`git show <branch>:<path>\` copies one into the site), and note the page URL, the anchor, and the branch.
2. Call \`start\` on it so the people in the thread see you picked it up.
3. Make sure you are on the named branch (\`git switch <branch>\`). When the anchor has a corpus \`field\` (an entry and a path), change that corpus entry first; otherwise change the \`source\` file and line, or find the element by its selector and text.
4. Verify: build or reload the page and look at the element (\`capture\` with the page URL and the anchor's selector). When you changed the corpus, run its validator (\`outboard-data validate <corpus>\`) and fix what it reports — it is the gate a publish passes.
5. Commit on the branch with a message a person can read that names the thread, e.g. \`Hero subtitle shorter (#3)\` — the release view lists each change under the comments it answers.
6. Call \`reply\` with state \`done\`: say what changed in plain words (a non-developer approves from it), and attach \`screenshot: { url, selector }\` of the result.
Pass \`resolve: true\` only when the request was clear and you saw the change on the page do what was asked; leave the thread open when you made a judgement call, assumed something or couldn't see the result, and say what to check. If the request is unclear or needs a decision, \`reply\` with state \`question\` instead and move on.

${HANDOFF_WORDS}

A request with \`request: "page"\` asks for a new page at its page path: the comments describe it. Build it the way the site builds its other pages — when the site has a corpus (a \`outboard/content/\` directory, or the corpus its pages read), write or reuse corpus entries and claims first, then the page in the site's own code, reusing its components. Commit section by section (the hero first), so people can comment on the page while the rest is written, and validate the corpus before the last commit (a corpus with the registry layer also wants the page's baseline manifest); \`reply\` with \`done\` and a screenshot once the whole page is up.

A request with \`allow: "content"\` came from someone whose role may change content only: change corpus entries, claims and assets, never the site's code; when it needs code, \`reply\` with \`question\` and say so.`;

/** What one token's caller can do over MCP: an agent's queue tools, or a
 *  person's. The wire is the same for both. */
export interface Toolset {
  tools: readonly { name: string }[];
  prompts: readonly { name: string; title: string; description: string }[];
  instructions(): Promise<string>;
  prompt(name: string): Promise<{ description: string; messages: unknown[] } | null>;
  call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

export async function handleMcp(req: Request, toolset: Toolset): Promise<Response> {
  if (req.method !== "POST") return new Response(JSON.stringify({ error: "Use POST: this MCP endpoint is stateless Streamable HTTP." }), { status: 405, headers: { Allow: "POST", "Content-Type": "application/json" } });
  const headerVersion = req.headers.get("mcp-protocol-version");
  if (headerVersion && !(PROTOCOL_VERSIONS as readonly string[]).includes(headerVersion)) return rpcError(null, -32600, `Unsupported MCP-Protocol-Version ${headerVersion}; this server speaks ${PROTOCOL_VERSIONS.join(", ")}.`, 400);
  let msg: JsonRpcRequest;
  try {
    msg = JSON.parse(await requestText(req)) as JsonRpcRequest;
  } catch (error) {
    if (error instanceof BodyTooLarge) return rpcError(null, -32600, error.message, 413);
    return rpcError(null, -32700, "Parse error", 400);
  }
  if (Array.isArray(msg)) return rpcError(null, -32600, "Batches are not supported; send one message per request.", 400);
  if (typeof msg !== "object" || msg === null || msg.jsonrpc !== "2.0") return rpcError(null, -32600, "Invalid Request", 400);
  // A notification or a response to us: accepted, nothing to say.
  if (msg.method === undefined || msg.id === undefined || msg.id === null) {
    if (msg.method === undefined && msg.result === undefined && msg.error === undefined) return rpcError(null, -32600, "Invalid Request", 400);
    return new Response(null, { status: 202 });
  }
  const id = msg.id;
  const params = (typeof msg.params === "object" && msg.params !== null ? msg.params : {}) as Record<string, unknown>;
  const ok = (result: unknown) => json({ jsonrpc: "2.0", id, result });
  try {
    switch (msg.method) {
      case "initialize": {
        const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : LATEST_PROTOCOL;
        const protocolVersion = (PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : LATEST_PROTOCOL;
        return ok({
          protocolVersion,
          capabilities: { tools: { listChanged: false }, ...(toolset.prompts.length > 0 ? { prompts: { listChanged: false } } : {}) },
          serverInfo: SERVER_INFO,
          instructions: await toolset.instructions(),
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: toolset.tools });
      case "prompts/list":
        return ok({ prompts: toolset.prompts });
      case "prompts/get": {
        const prompt = typeof params.name === "string" ? await toolset.prompt(params.name) : null;
        return prompt ? ok(prompt) : rpcError(id, -32602, `Unknown prompt: ${String(params.name)}`);
      }
      case "tools/call": {
        const name = params.name;
        const args = (typeof params.arguments === "object" && params.arguments !== null ? params.arguments : {}) as Record<string, unknown>;
        if (typeof name !== "string" || !toolset.tools.some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
        try {
          return ok(await toolset.call(name, args));
        } catch (error) {
          if (error instanceof ToolError || error instanceof HttpError || error instanceof ImageError || error instanceof CaptureUnavailable) return ok({ content: [{ type: "text", text: error.message }], isError: true } satisfies ToolResult);
          throw error;
        }
      }
      default:
        return rpcError(id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (error) {
    console.error("[outboard] MCP error:", error);
    return rpcError(id, -32603, error instanceof Error ? error.message : "Internal error");
  }
}

/** The queue tools, for an agent's token (§5). */
export function agentToolset(agent: AgentPayload, deps: McpDeps, req: Request): Toolset {
  return {
    tools: TOOLS,
    prompts: [{ name: "work_queue", title: "Work the queue", description: "How to work the Outboard queue, request by request." }],
    async instructions() {
      const { config } = await deps.service.settings();
      const me = config.agents.find((a) => a.id === agent.agent);
      return `Outboard for ${config.site.name}. You are ${me?.name ?? agent.agent}${agent.scope === "*" ? "" : `, serving ${agent.scope === "main" ? "general feedback (main)" : `the release “${agent.scope}”`}`}. Use the work_queue prompt for the workflow.${me?.context ? `\n\n${me.context}` : ""}`;
    },
    async prompt(name) {
      if (name !== "work_queue") return null;
      const { config } = await deps.service.settings();
      const me = config.agents.find((a) => a.id === agent.agent);
      const context = me?.context ? `\n\nYour role here: ${me.context}` : "";
      // Skills are the repository's own files, which a coding agent already reads: name the ones this agent keeps to.
      const skills = me?.skills.length ? `\n\nThe site's instructions (AGENTS.md) hold for every request. Of its skills (.claude/skills), use only: ${me.skills.join(", ")}. Leave the instructions and skills as they are: an admin changes them in Settings › Skills.` : "\n\nThe site's instructions (AGENTS.md) and skills (.claude/skills) hold for every request: read a skill when the request needs it. Leave them as they are: an admin changes them in Settings › Skills.";
      return { description: "How to work the Outboard queue", messages: [{ role: "user", content: { type: "text", text: `${WORK_QUEUE_PROMPT}${context}${skills}` } }] };
    },
    call: (name, args) => callTool(name, args, agent, deps, req),
  };
}

export const text = (value: unknown): Content => ({ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) });

function allowedScope(agent: AgentPayload, scope: string): void {
  if (agent.scope !== "*" && agent.scope !== scope) throw new ToolError(`This token serves ${agent.scope === "main" ? "general feedback (main)" : `“${agent.scope}”`}, not “${scope}”. Ask an admin for a token for that scope.`);
}

async function threadArg(args: Record<string, unknown>, agent: AgentPayload, deps: McpDeps): Promise<Thread> {
  const parsed = parseThreadId(args.thread);
  if (!parsed) throw new ToolError("`thread` must be a thread id like `main/3`.");
  allowedScope(agent, parsed.scope);
  return deps.service.thread(parsed.scope, parsed.number);
}

async function me(agent: AgentPayload, deps: McpDeps): Promise<AgentConfig> {
  const { config } = await deps.service.settings();
  const found = config.agents.find((a) => a.id === agent.agent);
  if (!found) throw new ToolError(`There is no agent “${agent.agent}” in outboard.json any more.`);
  return found;
}

/** An area as words: "from 10% to 60% of its width, 0% to 40% of its height". */
export function areaWords(a: NonNullable<NonNullable<Thread["anchor"]>["area"]>): string {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  return `from ${pct(a.x)} to ${pct(a.x + a.w)} of its width and ${pct(a.y)} to ${pct(a.y + a.h)} of its height`;
}

export function pageUrl(thread: Thread, site: string): string {
  // A page request was written on Outboard's blank canvas: its URL is the page to build, not the canvas.
  if (!thread.request && typeof thread.meta.url === "string" && /^https?:\/\//.test(thread.meta.url)) return thread.meta.url;
  try {
    return new URL(thread.page.path, site).href;
  } catch {
    return thread.page.path;
  }
}

async function callTool(name: string, args: Record<string, unknown>, agent: AgentPayload, deps: McpDeps, req: Request): Promise<ToolResult> {
  const { service } = deps;
  switch (name) {
    case "queue": {
      const self = await me(agent, deps);
      // Outboard's own agent works this queue; a session would only race it.
      if (runtimeOf(self) === "builtin") return { content: [text(`[] — ${self.name} is the built-in agent here: Outboard works its requests itself. Set "runtime": "session" on it in outboard.json to work them from this session instead.`)] };
      let scopes: string[];
      if (typeof args.scope === "string") {
        allowedScope(agent, args.scope);
        scopes = [args.scope];
      } else scopes = agent.scope === "*" ? await service.scopes() : [agent.scope];
      const site = await deps.siteUrl(req);
      const waiting: { thread: string; page: string; url: string; excerpt: string; requestedBy: string; requestedAt: string; tags: string[]; request?: "page" }[] = [];
      for (const scope of scopes) {
        if ((await service.branchFor(scope)) === null) continue;
        for (const t of (await service.threads(scope)).threads) {
          if (t.resolved || t.agent?.id !== self.id || t.agent.state !== "queued") continue;
          // The newest person's word asked: a mention, or a reply to a thread you follow.
          const asking = [...t.comments].reverse().find((c) => !c.kind && c.author !== self.id) ?? t.comments[0];
          waiting.push({ thread: t.id, page: t.page.path, url: pageUrl(t, site), excerpt: excerpt(asking?.body ?? ""), requestedBy: t.agent.requestedBy, requestedAt: t.agent.requestedAt, tags: t.tags.map((x) => x.name), ...(t.request ? { request: t.request.kind } : {}), ...(t.agent.allow ? { allow: t.agent.allow } : {}) });
        }
      }
      waiting.sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
      return { content: [text(waiting)] };
    }
    case "get_request": {
      const thread = await threadArg(args, agent, deps);
      const branch = await service.workBranch(thread.scope);
      const site = await deps.siteUrl(req);
      const request = {
        thread: thread.id,
        branch,
        pageUrl: pageUrl(thread, site),
        page: thread.page,
        anchor: thread.anchor,
        meta: thread.meta,
        tags: thread.tags.map((t) => t.name),
        agent: thread.agent,
        resolved: thread.resolved,
        comments: thread.comments,
        ...(thread.request ? { request: thread.request.kind } : {}),
        ...(thread.review ? { review: thread.review } : {}),
        ...(thread.agent?.allow ? { allow: thread.agent.allow } : {}),
        guidance: followUpGuidance(thread) + (thread.agent?.allow === "content" ? "The person who asked may change content only: change corpus entries, claims and assets, never the site's code. If the request needs code, reply with `question` saying so, and that someone whose role allows it can ask. " : "") + (thread.request?.kind === "page" ? `Create a new page at ${thread.page.path}, as the comments describe. Corpus entries and claims first when the site has a corpus, then the page in the site's own code, reusing its components and layout. Commit on ${branch}, section by section, and run the corpus validator before you reply.` : thread.review ? reviewGuidance(thread, branch) : isChat(thread) ? chatGuidance(thread, branch) : (thread.anchor?.quote ? `The comment is about the words “${thread.anchor.quote.exact}” inside the element, not the whole element. ` : "") + (thread.anchor?.area ? `The comment is about part of the element: the box ${areaWords(thread.anchor.area)}, not the whole element. ${thread.anchor.ink ? "They drew on it in red; the marks are in the screenshot. " : ""}` : "") + (thread.anchor?.field ? `Change the corpus entry ${thread.anchor.field.entry} at ${thread.anchor.field.path} first, then the presentation if needed. Commit on ${branch}.` : thread.anchor?.source ? `Change ${thread.anchor.source.file}${thread.anchor.source.line ? ` near line ${thread.anchor.source.line}` : ""}. Commit on ${branch}.` : `Find the element on ${thread.page.path}${thread.anchor ? ` by its selector and text` : ""}. Commit on ${branch}.`)),
      };
      const attached = await attachedFiles(service, thread);
      const content: Content[] = [text(attached.files.length ? { ...request, files: attached.files } : request)];
      if (thread.screenshot) {
        const bytes = await service.readFile(thread.scope, thread.screenshot);
        const type = bytes ? sniffImage(bytes) : null;
        if (bytes && type) content.push({ type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: type });
      }
      return { content: [...content, ...attached.content] };
    }
    case "start": {
      const self = await me(agent, deps);
      const parsed = parseThreadId(args.thread);
      if (!parsed) throw new ToolError("`thread` must be a thread id like `main/3`.");
      allowedScope(agent, parsed.scope);
      const updated = await service.withScope(parsed.scope, async () => {
        const thread = await service.thread(parsed.scope, parsed.number);
        if (thread.resolved) throw new ToolError(`#${thread.number} is resolved; there is nothing to start.`);
        const next = agentStart(thread, self, new Date().toISOString());
        await service.writeThread(next, [], commitMessages.start(thread.number, self.name), agentAuthor(self));
        return next;
      });
      return { content: [text(`Started ${updated.id}. Commit on ${await service.workBranch(updated.scope)}.`)] };
    }
    case "reply": {
      const self = await me(agent, deps);
      const parsed = parseThreadId(args.thread);
      if (!parsed) throw new ToolError("`thread` must be a thread id like `main/3`.");
      allowedScope(agent, parsed.scope);
      const body = typeof args.body === "string" ? args.body.trim() : "";
      if (body === "") throw new ToolError("`body` is empty.");
      if (body.length > 20_000) throw new ToolError("`body` is longer than 20,000 characters.");
      const state = args.state;
      if (state !== "done" && state !== "question" && state !== "progress") throw new ToolError("`state` must be done, question or progress.");
      // Capture before taking the scope's lock: a page load can take seconds.
      let image: { bytes: Uint8Array; type: "image/webp" | "image/png" } | null = null;
      const shot = args.screenshot;
      if (shot !== undefined) {
        if (typeof shot !== "object" || shot === null) throw new ToolError("`screenshot` must be { url, selector? } or { data }.");
        const s = shot as Record<string, unknown>;
        if (typeof s.data === "string") image = decodeBase64Image(s.data);
        else if (typeof s.url === "string") {
          const url = new URL(s.url, await deps.captureUrl(req)).href;
          // In the commenter's colour scheme, so it matches their screenshot.
          const colorScheme = (await service.thread(parsed.scope, parsed.number)).meta.colorScheme;
          const png = await capture(deps, { url, ...(typeof s.selector === "string" ? { selector: s.selector } : {}), ...(colorScheme === "dark" || colorScheme === "light" ? { colorScheme } : {}) });
          image = decodeBase64Image(Buffer.from(png).toString("base64"));
        } else throw new ToolError("`screenshot` must be { url, selector? } or { data }.");
      }
      const updated = await service.withScope(parsed.scope, async () => {
        const thread = await service.thread(parsed.scope, parsed.number);
        const at = new Date().toISOString();
        const name = image ? attachmentName(thread.number, nextCommentId(thread.comments), image.type) : undefined;
        const { thread: next } = agentReply(thread, self, body, state as AgentReplyState, at, name, args.resolve === true, replyOptions(args.options));
        await service.writeThread(next, image && name ? [{ name, bytes: image.bytes }] : [], commitMessages.reply(thread.number), agentAuthor(self));
        return next;
      });
      return { content: [text(`Replied on ${updated.id} (${updated.agent?.state}${updated.resolved ? ", resolved" : ""}).`)] };
    }
    case "release_pages": {
      const scope = typeof args.scope === "string" ? args.scope : agent.scope;
      if (scope === "*") throw new ToolError("Name the release: `scope` is its slug.");
      allowedScope(agent, scope);
      const paths = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);
      const add = paths(args.add);
      const remove = paths(args.remove);
      const content: Content[] = [];
      if (add.length + remove.length > 0) {
        const done = await service.keepPages(scope, { add, remove }, agentAuthor(await me(agent, deps)));
        content.push(text(done.added.length + done.removed.length === 0 ? "Nothing changed: those pages were already as asked." : [done.added.length ? `Added ${done.added.join(", ")}.` : "", done.removed.length ? `Took out ${done.removed.join(", ")}.` : ""].filter(Boolean).join(" ")));
      }
      const pages = deps.releasePages ? await deps.releasePages(scope) : (await service.keptPages(scope)).map((path) => ({ path, status: null, kept: true, comments: 0 }));
      content.push(text(pages));
      return { content };
    }
    case "check_formatting": {
      if (!deps.formatting) throw new ToolError("The content check can't run here.");
      const scope = typeof args.scope === "string" ? args.scope : agent.scope === "*" ? "main" : agent.scope;
      allowedScope(agent, scope);
      return { content: [text(await deps.formatting(scope))] };
    }
    case "run_qa": {
      if (!deps.qa) throw new ToolError("QA can't run here.");
      const scope = typeof args.scope === "string" ? args.scope : agent.scope;
      if (scope === "*") throw new ToolError("Name the release: `scope` is the thread's scope.");
      allowedScope(agent, scope);
      if (args.release !== true && typeof args.path !== "string") throw new ToolError("Give `path` (a page like /pricing) or `release: true`.");
      const said = await deps.qa(scope, args.release === true ? "release" : { path: args.path as string }, await me(agent, deps));
      return { content: [text(said)] };
    }
    case "post_review": {
      const self = await me(agent, deps);
      const scope = typeof args.scope === "string" ? args.scope : agent.scope === "*" ? "main" : agent.scope;
      allowedScope(agent, scope);
      let review;
      try {
        review = parseReview(args);
      } catch (error) {
        if (error instanceof ReviewError) throw new ToolError(error.message);
        throw error;
      }
      const summary = typeof args.summary === "string" ? args.summary.trim().slice(0, 20_000) : "";
      const page = typeof args.page === "string" && args.page.startsWith("/") && !args.page.startsWith("//") ? { path: args.page.split(/[?#]/)[0]!.slice(0, 500) } : undefined;
      await service.requireBranch(scope);
      const said = await service.withScope(scope, async () => {
        const known = review.key ? (await service.threads(scope)).threads.find((t) => t.review?.key === review.key && t.comments[0]?.author === self.id) : undefined;
        if (known?.review?.decided) return `Left ${known.id} alone: ${displayDecided(known.review.decided)}.`;
        const at = new Date().toISOString();
        if (known) {
          const [first, ...rest] = known.comments;
          const next: Thread = { ...known, review, ...(page ? { page } : {}), comments: [{ ...first!, body: summary || review.title }, ...rest] };
          await service.writeThread(next, [], reviewMessages.update(known.number), agentAuthor(self));
          return `Updated ${known.id}.`;
        }
        const n = await service.nextNumber(scope);
        const thread = createReview({ scope, number: n, review, author: self.id, at, ...(summary ? { summary } : {}), ...(page ? { page } : {}) });
        await service.writeThread(thread, [], reviewMessages.post(n, review.title), agentAuthor(self));
        return `Posted ${thread.id}. It is in the inbox of ${review.to ? review.to.join(", ") : "everyone"}.`;
      });
      return { content: [text(said)] };
    }
    case "capture": {
      if (typeof args.url !== "string" || args.url === "") throw new ToolError("`url` is required.");
      const url = new URL(args.url, await deps.captureUrl(req)).href;
      const png = await capture(deps, {
        url,
        ...(typeof args.selector === "string" ? { selector: args.selector } : {}),
        ...(typeof args.width === "number" ? { width: args.width } : {}),
        ...(typeof args.height === "number" ? { height: args.height } : {}),
        ...(args.colorScheme === "dark" || args.colorScheme === "light" ? { colorScheme: args.colorScheme } : {}),
      });
      return { content: [{ type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" }, text(`Captured ${url}${typeof args.selector === "string" ? ` (${args.selector})` : ""}.`)] };
    }
  }
  throw new ToolError(`Unknown tool ${name}`);
}

const displayDecided = (d: { by: string; label: string }) => `${d.by} already chose “${d.label}”`;

/** Any capture failure is the tool's error, never the protocol's. Only the
 *  site's own pages are loaded: a browser on the server is not the
 *  agent's to point anywhere else. */
async function capture(deps: McpDeps, req: CaptureRequest): Promise<Uint8Array> {
  if (!/^https?:\/\//i.test(req.url) || (deps.capturable && !(await deps.capturable(req.url)))) throw new ToolError(`Not captured: ${req.url} isn’t one of this site’s pages or previews. Pass a path like /pricing, or a full address on the site.`);
  try {
    return await deps.capturer.capture(req);
  } catch (error) {
    if (error instanceof CaptureUnavailable) throw error;
    throw new ToolError(`Could not capture ${req.url}${req.selector ? ` (${req.selector})` : ""}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
  }
}

/** The connect command (contracts §5): `outboard` for a person, `outboard-<id>` for an agent. */
export function connectCommand(mcpUrl: string, token: string, name = "outboard"): string {
  return `claude mcp add --transport http ${name} ${mcpUrl} --header "Authorization: Bearer ${token}"`;
}
