// The built-in agent: Outboard calls a model API directly, using a key the
// site owner provides, and people chat with it from any browser or phone
// (contracts §7). When a thread queues an agent
// whose runtime is `builtin`, Outboard works the request itself: it reads the
// thread, the page and the repository through the store, edits the corpus
// first and the site's code when the asker's role allows, commits each
// change as the agent on the release's branch, checks the corpus, and
// replies in the thread with what it did and a screenshot — the same loop a
// connected Claude Code session runs over MCP, with no developer online.
//
// The model sits behind `AgentModel` (one Messages call), so tests script
// it and the writer fills it in production. The tools are Outboard's
// own and only touch the repository through the store: a hosted site's
// agent commits through GitHub exactly as a local one commits through git.

import { hasWriter, writer } from "@nocodesupplyco/outboard-models";
import { type Anthropic, type WriterClient, WriterUnavailable, writerClient } from "@nocodesupplyco/outboard-models/writer";
import { CaptureIncomplete, CaptureUnavailable, liveScript, type Capturer, type CaptureRequest, type Inspection } from "./capture.js";
import { editSkill, isSkillPath, readSkills, skillsFor, skillsPrompt } from "./skills.js";
import { roleOf } from "./config.js";
import { checkCorpus } from "./check.js";
import type { Corpus } from "./content.js";
import { agentAuthor, HttpError, type OutboardService, type ReleasePage } from "./service.js";
import { StoreChangedError } from "./store.js";
import type { PageSource } from "./preview.js";
import { liveChanges } from "./live.js";
import { readPage } from "./site.js";
import { reviewGuidance } from "./review.js";
import { followUpGuidance, HANDOFF_WORDS } from "./triggers.js";
import { agentReply, agentStart, agentStop, OPTIONS_HELP, replyOptions, chatGuidance, commitMessages, isChat, nextCommentId, parseThreadId, sameElement, type AgentReplyState } from "./threads.js";
import type { AgentConfig, AgentTiming, EntryDoc, LiveChanges, Thread, ThreadAgent } from "./types.js";
import { extOf, fileLabel, fileType } from "./attachments.js";
import { findLinks, googleExport, readLink, type LinkRead } from "./links.js";
import { officeText } from "./office.js";
import { keptPath, ownPath, PAGES_DIR } from "./own.js";

/** One turn of the conversation. Production: the writer's; tests: a script. */
export type AgentModel = WriterClient["turn"];

/** Who works an agent's queue: the config's say, else Outboard itself when the writer is set up. */
export function runtimeOf(agent: AgentConfig, writerReady = hasWriter()): "builtin" | "session" {
  return agent.runtime ?? (writerReady ? "builtin" : "session");
}

/** The writer as the agent's model, or null when no key is set. */
export function writerModel(): AgentModel | null {
  const client = writerClient();
  return client ? (req) => client.turn(req) : null;
}

export interface AgentDeps {
  service: OutboardService;
  corpus: Corpus | null;
  /** Where the site answers, for reading and capturing its pages. */
  siteOrigin: string;
  /** Where a branch's pages render when that isn't the site — a hosted
   *  draft's preview build — with a note when they aren't its newest.
   *  It waits for the newest build unless `wait` is false. */
  pages?: (branch: string, wait?: boolean) => Promise<PageSource>;
  fetch: typeof fetch;
  capturer: Capturer;
  basePath: string;
  model: AgentModel;
  /** A write landed: forget cached reads of the corpus and the site. */
  onWrite?: () => void;
  /** Every page in a scope's release, for release_pages. */
  releasePages?: (scope: string) => Promise<ReleasePage[]>;
  /** QA mode's own run: one page or the scope's release checked,
   *  each finding filed as a comment from the agent; its report in words. */
  qa?: (scope: string, target: "release" | { path: string }, agent: AgentConfig) => Promise<string>;
  /** The most model calls one request may take. Default 40. */
  maxTurns?: number;
  /** The most tokens one request may use, read and written, cached or not. Default three million. */
  maxTokens?: number;
}

const MAX_READ = 60_000;
const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|\.astro|\.next|\.outboard|\.turbo|coverage)(\/|$)/i;
/** Environment files: never read, never written. */
const SECRET_FILE = /(^|\/)\.env/i;
const TEXT_FILE = /\.(astro|html?|css|scss|js|mjs|cjs|ts|tsx|jsx|json|md|mdx|markdown|ya?ml|txt|svg|vue|svelte|toml)$/i;

// ---------------------------------------------------------------------------
// The tools

/** A conversation outside Outboard picks the release it works in. */
const USE_RELEASE: Anthropic.Tool = {
  name: "use_release",
  description: "Work in one of the site's open releases: when the person names one (“add this to Spring launch”), or the conversation's release isn't the one they mean. Call it before changing anything; every change after goes there, and your reply carries its preview. Without it, the conversation's own release is used, or your first change starts a new one.",
  input_schema: { type: "object", properties: { release: { type: "string", description: "The release's slug, from the open releases listed in the request." } }, required: ["release"] },
};

const TOOLS: Anthropic.Tool[] = [
  {
    name: "list_files",
    description: "Files in the repository under a directory (repo-relative), recursively. Build output and node_modules are left out. Use it to find the corpus entry or page file you need.",
    input_schema: { type: "object", properties: { dir: { type: "string", description: 'A repo-relative directory; "" for the whole repository.' } }, required: ["dir"] },
  },
  {
    name: "read_file",
    description: "A text file from the release's branch, with line numbers. A long file comes as its first part, with how many lines it has: read on with `from` (and `to`), or read only the lines search_files pointed at. `live: true` reads the live site's version instead (to settle what bring_in_live_changes reports both changed).",
    input_schema: { type: "object", properties: { path: { type: "string" }, from: { type: "integer", description: "The first line to read, counted from 1." }, to: { type: "integer", description: "The last line to read." }, live: { type: "boolean" } }, required: ["path"] },
  },
  {
    name: "search_files",
    description: "Where a piece of text appears in the repository's text files (case-insensitive): path, line number and the line. Use it to find which file holds the words on the page.",
    input_schema: { type: "object", properties: { text: { type: "string" }, dir: { type: "string", description: 'Narrow to a directory; "" for everywhere.' } }, required: ["text"] },
  },
  {
    name: "edit_file",
    description: "Replace one exact piece of text in a file with another, and commit it as you on the release's branch. `old_text` must appear exactly once; include enough around it to be unique. Prefer this to write_file for changes to existing files.",
    input_schema: {
      type: "object",
      properties: { path: { type: "string" }, old_text: { type: "string" }, new_text: { type: "string" }, message: { type: "string", description: "A commit subject a person can read, e.g. “Hero subtitle shorter”." } },
      required: ["path", "old_text", "new_text", "message"],
    },
  },
  {
    name: "write_file",
    description: "Create a file, or replace its whole content, and commit it as you on the release's branch. Use for new files (a new corpus entry, a new page).",
    input_schema: { type: "object", properties: { path: { type: "string" }, content: { type: "string" }, message: { type: "string" } }, required: ["path", "content", "message"] },
  },
  {
    name: "read_page",
    description: "A page of the site as a visitor gets it now, as text: its title, the corpus entries it shows (from data-outboard-field), and its readable words. It has no styles by design — to see how the page looks use view_page, and to check a style use inspect_element.",
    input_schema: { type: "object", properties: { path: { type: "string", description: "A path like /pricing." } }, required: ["path"] },
  },
  {
    name: "view_page",
    description: "A screenshot of a page as it renders now on the draft, framed as the comment saw it (its viewport and scroll) when it's the thread's page — so it pairs with the comment's screenshot — or one element of it, by CSS selector.",
    input_schema: { type: "object", properties: { path: { type: "string" }, selector: { type: "string" } }, required: ["path"] },
  },
  {
    name: "inspect_element",
    description: "What the browser made of the elements a CSS selector matches on a page of the draft, as it renders now: how many match, and for each its box, computed styles, the pixel gap to the elements before and after it, its parent, and the style rules that apply to it — plus whether the page's stylesheets loaded. Use it to check a style or layout change took: inspect with the selector of the rule you wrote (0 matches means the rule styles nothing), and inspect the element itself to see the computed value and the gap change.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string", description: "A path like /pricing." },
        selector: { type: "string" },
        properties: { type: "array", items: { type: "string" }, description: "Computed properties to report, like margin-top; a useful default set otherwise." },
      },
      required: ["path", "selector"],
    },
  },
  {
    name: "use_attachment",
    description: "Copy a file someone attached to the thread (an image, a PDF, a spreadsheet…) into the repository at `path`, and commit it as you on the release's branch — to use an attached image on the site, say. `file` is the attachment's stored name from the thread. When the site has a corpus, an image goes under its assets/ and is named in assets/assets.json.",
    input_schema: { type: "object", properties: { file: { type: "string" }, path: { type: "string" }, message: { type: "string" } }, required: ["file", "path", "message"] },
  },
  {
    name: "read_link",
    description: "Read a link someone gave: a web page as its words, a Google Doc, Sheet or Slides share link as the document (Markdown, CSV per sheet tab, slide text), a PDF, a picture, or an Office file. Google files open only when shared as \"Anyone with the link\"; if one is private, ask them to change its sharing or attach it. Google links in the thread are already read for you below.",
    input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
  {
    name: "check_content",
    description: "Run the corpus validator over the release's corpus — the check a publish has to pass. A commit to a corpus file answers with this check already, so call it only to check again; fix what it reports.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "bring_in_live_changes",
    description: "Bring the live site's changes into this release (the live branch merged into the release's branch, as GitHub's Update branch does). Use it when someone asks for it, or when the release needs something the live site has gained since it started. If both changed the same lines it stops, names the files and changes nothing: then read each file's live version (read_file with live: true), write it to the release unchanged, bring the changes in, and redo the release's change on top.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "release_pages",
    description: "The pages in this request's release: those it changed, those commented on in it, and those added by hand — what Pages lists first and the canvas shows. `add` puts pages in the release before anything changes on them, when someone asks for a page to be part of it; `remove` takes hand-added ones out. A page the release changed or was commented on stays in it.",
    input_schema: { type: "object", properties: { add: { type: "array", items: { type: "string" }, description: "Page paths, like /pricing." }, remove: { type: "array", items: { type: "string" } } } },
  },
  {
    name: "run_qa",
    description: "Run QA, exactly as the QA sheet does: check one page, or every page this release changed or was commented on, as a visitor gets it, for broken links and images, a missing title or description, images with no text alternative, headings, words typed twice and spelling. Each problem is filed as its own comment from you, pinned where it is (never twice). Use it when someone asks you to QA, proofread or check pages for problems; then reply with what it found, and fix what they asked you to fix.",
    input_schema: { type: "object", properties: { path: { type: "string", description: "One page, like /pricing." }, release: { type: "boolean", description: "true for every page in this release." } } },
  },
  {
    name: "reply",
    description: "Reply in the thread — the last step of every request. `done`: say what you changed in plain words a non-developer can approve from. `question`: ask the people in the thread what you need to know (and stop). `progress`: a note while you keep working. A done reply after a change carries an after picture of the page as the comment saw it, beside the comment's own (a reply that changed nothing carries none); give `screenshot` only to show a different page or one element instead. `resolve` (done only): true resolves the thread for the people in it.",
    input_schema: {
      type: "object",
      properties: {
        body: { type: "string" },
        state: { type: "string", enum: ["done", "question", "progress"] },
        options: { type: "array", items: { type: "string" }, description: OPTIONS_HELP },
        screenshot: { type: "object", properties: { path: { type: "string" }, selector: { type: "string" } }, required: ["path"] },
        resolve: { type: "boolean", description: "true when the request was clear and you saw your change on the page do what was asked; false when someone should check it: you made a judgement call or an assumption, or couldn't see the result." },
      },
      required: ["body", "state"],
    },
  },
];

/** Outboard's own settings, for a request from someone who manages Outboard:
 *  the same checked writes Settings makes, never the files themselves. People,
 *  roles and the site's mods are not among them. */
const SETTINGS_TOOLS: Anthropic.Tool[] = [
  {
    name: "read_settings",
    description: "Outboard's own settings as Settings shows them: the agents (handle, name, instructions, skills, models), the tasks (name, words, agent, schedule or trigger), Outboard's prompts, the theme's values, and the site's skills by name. Read them before save_settings or save_skill.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "save_settings",
    description: "Change Outboard's settings, checked exactly as Settings checks them, in one commit as you. Give only the parts that change. `agents` and `tasks` are each the whole list as read_settings gave it with your change made (leaving one out removes it); a renamed agent carries `was`, its old handle. A new task needs `id` (lowercase words and hyphens), `name`, `prompt` and `agent`, and may carry `schedule` or `on` in the shape the existing tasks use. `prompts` is by id, null for Outboard's default. `theme` is the theme's values, null for Outboard's own. A refusal says what to fix. It takes effect at once for everyone, outside any release.",
    input_schema: { type: "object", properties: { agents: { type: "array", items: { type: "object" } }, tasks: { type: "array", items: { type: "object" } }, prompts: { type: "object" }, theme: { type: ["object", "null"] } } },
  },
  {
    name: "save_skill",
    description: "Add one of the site's skills (no `id`; give `name`) or change one (`id` from read_settings): `description` is the line agents decide from, when to use it; `body` is its instructions in Markdown. One commit as you on the release's branch, published with it.",
    input_schema: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, description: { type: "string" }, body: { type: "string" } }, required: ["description", "body"] },
  },
];

/** For a request from someone who manages Outboard. */
export const SETTINGS_NOTE =
  "The person who asked manages Outboard, so when they ask for a change to Outboard itself (set up or change an agent, a task, a skill, a prompt, the theme) make it with read_settings, save_settings and save_skill, then say in your reply what you set up and where they can adjust it (Settings › Agents, Tasks, Skills). Write an agent's instructions or a task's words in full, as a careful person would brief a colleague. People, roles and the site's mods are not yours to change: say that an admin does that in Settings › People, or a developer in the repository. Use these tools only when the request asks for such a change.";

function systemPrompt(agent: AgentConfig, siteName: string, skills: string): string {
  return [
    `You are ${agent.name}, the agent built into Outboard for the site “${siteName}”. People leave comments on the live site, or post in the release's chat, and mention you; you turn each request into changes on the release's branch and reply in the thread.`,
    // The site's own rules and skills: the files every coding agent reads.
    skills,
    // An agent's own instructions are its role; the site's rules are in its instructions file.
    agent.context ? `Your role here: ${agent.context}` : "",
    "How to work a request:",
    "1. Read the thread and look at the screenshot and any files people attached (images, PDFs, documents, spreadsheets: they are context, or the very thing to use — use_attachment puts one in the repository) and any links they gave (Google files come already read; read_link reads any other). Note the page, the element (its selector, source file and corpus field when given), any quoted words, and any `area`: the part of the element they marked, as fractions of its width and height (with `ink`, they drew on it in red: the marks are in the screenshot).",
    "2. Content first. When the element has a corpus field, change that corpus entry (JSON or Markdown under the corpus directory) — keep every block id as it is; give a new block a new id. Otherwise find the words with search_files and change the file that holds them. Change the site's code (pages, components, styles) only when the request needs it, reusing the site's own components and patterns.",
    "3. Commit small: each edit_file or write_file is one commit; give it a subject a person can read.",
    "4. Verify on the draft before you reply. After a change to words, read_page. After a change to styles or layout, inspect_element with the selector of the rule you wrote (0 matches means it styles nothing: read the page's markup and fix the selector) and on the element itself (is the computed value, the gap, what you meant?), then view_page and compare it with the comment's screenshot. A commit to the corpus answers with the content check: fix what it reports. If what you see isn't what was asked, fix it and look again.",
    "5. reply with state done: what changed, in plain words. Resolve the thread (resolve: true) only when the request was clear and you saw the change on the page do what was asked; leave it open (resolve: false) when you made a judgement call (a size, a colour, a word choice they didn't give), assumed something, or couldn't see the result — and say in the reply what to check. If the request is unclear or needs a decision, reply with state question instead.",
    "A new-page request (request: page) asks for a page at the thread's path: write or reuse corpus entries and claims first, then the page in the site's own code, the way its other pages are built; commit the hero first so people can comment while you write the rest.",
    HANDOFF_WORDS,
    "A person's comment with `pointsAt` points at something on a page, picked as a comment's pin would mark it (its page and anchor: selector, source, corpus field, any area or quoted words); its screenshot, with a pin on the spot, is that comment's last file. What they say is about that element.",
    "Once asked into a thread you follow it: a later reply can reach you without naming you. The newest person's comment is what you're asked now; the rest is context.",
    "Keep replies short and friendly. Say “draft” for a branch and “publish” for a merge; never paste code or diffs into a reply.",
  ]
    .filter(Boolean)
    .join("\n");
}

/** When the thread carries page problems. */
export const PROBLEMS_NOTE =
  "`meta.problems` lists what went wrong on the page load the comment was made on: uncaught errors and console.error calls (with the first lines of their stacks), requests that failed (`status` 0: it never loaded) and images that didn't draw. They may be the very thing the comment is about, or have nothing to do with it: use them when they explain it, and don't fix one nobody asked about unless it's in the way. `[redacted]` and `[email]` stand where secrets and addresses were taken out.";

/** How a page is named in Outboard without touching what visitors and search engines see. */
export const LABEL_NOTE =
  'Outboard lists a page by its <title>. To name a page differently in Outboard alone (in Pages, search, comments), add `<meta name="outboard:label" content="…">` to that page\'s <head> in the site\'s own code and leave its <title> as it is; change the <title> only when the name visitors and search engines see should change.';

/** How a page's settings work, for an ask to add one or to set one Outboard couldn't. */
export const pageSettingsNote = (root: string): string =>
  `Each page has settings in Outboard (the pencil beside it in Pages): its name in Outboard, <title>, meta description and og:image, read from its <head>, and any controls kept in its settings file, ${root}/${PAGES_DIR}/<path>.json (${root}/${PAGES_DIR}/index.json for /, ${root}/${PAGES_DIR}/work.json for /work), which is yours to write: {"fields": {"showNews": {"type": "boolean", "label": "Show latest news", "description": "The news slider above the footer."}}, "values": {"showNews": true}}. A field's type is string (with "options" for a choice), number, boolean, date or list. When asked for a setting or a control on a page (a switch that hides a section, a choice of layout), declare it there with the value the page has now, and make the page's own code import that file and read values.<key>, so changing the value changes the page. The keys label, title, description and image are the standard four: once one is in "values", Outboard saves it there, so the page's code must read it from the file. A site with no build step can't read the file: there, change the page's HTML and say a control isn't possible, rather than add one that does nothing.`;

function requestText(thread: Thread, branch: string, pageUrl: string, corpusPath: string | null, outboardRoot: string, earlier: string[] = [], manages = false): string {
  const allow = thread.agent?.allow;
  return [
    `Request ${thread.id} on ${thread.page.path}${thread.page.title ? ` (“${thread.page.title}”)` : ""} — ${pageUrl}`,
    `Commit on: ${branch}`,
    corpusPath !== null ? `The corpus is at ${corpusPath || "the repository root"}/.` : "This site has no corpus: its words live in its pages.",
    `Outboard's own files (${outboardRoot}/) are not yours to change (the pages' settings files in ${outboardRoot}/${PAGES_DIR}/ aside)${corpusPath !== null && !ownPath(outboardRoot, corpusPath) && corpusPath.startsWith(`${outboardRoot}/`) ? `, apart from the corpus inside it` : ""}.`,
    allow === "content" ? "The person who asked may change content only: change corpus entries, claims and assets, never the site's code. If the request needs code, reply with a question saying so, and that someone whose role allows it can ask." : "",
    LABEL_NOTE,
    pageSettingsNote(outboardRoot),
    manages ? SETTINGS_NOTE : "",
    thread.about === "settings" ? "This message was started from Settings › Ask an agent: it is about Outboard's own settings." : "",
    followUpGuidance(thread).trim(),
    thread.meta.problems?.length ? PROBLEMS_NOTE : "",
    thread.request?.kind === "page" ? `This is a new-page request: build a page at ${thread.page.path}.` : thread.review ? reviewGuidance(thread, branch) : isChat(thread) ? chatGuidance(thread, branch) : "",
    earlier.length ? `Already committed on ${branch} for this thread, oldest first — by an earlier request in it, or by a run of this one that was cut off:\n${earlier.map((s) => `- ${s}`).join("\n")}\nThose changes are in the files now: read a file before you change it, and don't make them again.` : "",
    "",
    "The thread:",
    JSON.stringify({ ...(thread.review ? { review: thread.review } : {}), anchor: thread.anchor, meta: thread.meta, tags: thread.tags.map((t) => t.name), comments: thread.comments.filter((c) => c.kind !== "system").map((c) => ({ author: c.author, kind: c.kind ?? (c.task ? "task" : "person"), ...(c.task ? { task: c.task.name } : {}), body: c.body, ...(c.attachments?.length ? { files: c.attachments } : {}), ...(c.ref ? { pointsAt: c.ref } : {}), at: c.at })) }, null, 2),
  ]
    .filter((l) => l !== "")
    .join("\n");
}

/** What the model is told about a conversation outside Outboard. */
function conversationText(conv: Conversation, branch: string, corpusPath: string | null, outboardRoot: string, manages = false): string {
  const asker = conv.thread.comments.at(-1)?.author;
  return [
    `A request from ${conv.where}: ${asker ? `@${asker}` : "someone on the team"} mentioned you there. The conversation so far is below, newest last; the newest message from a person is what you're asked now, and the rest is context. It is about the site as a whole, not one page. Your reply goes back to ${conv.where}; nothing of the conversation is kept in Outboard, so put everything the people there need in it.`,
    conv.scope ? `Commit on: ${branch}, the release this conversation already has.` : `There is no release yet: you are reading the live site (${branch}). Your first commit starts a release named after the request, and every change after it goes there too; a question needs no release, so answer it without committing.`,
    conv.releases.length ? `The site's open releases: ${conv.releases.map((r) => `“${r.name}” (${r.slug})`).join(", ")}. When the person names one of them, or means one, use_release it before changing anything; ask if it's unclear which.` : "",
    corpusPath !== null ? `The corpus is at ${corpusPath || "the repository root"}/.` : "This site has no corpus: its words live in its pages.",
    `Outboard's own files (${outboardRoot}/) are not yours to change (the pages' settings files in ${outboardRoot}/${PAGES_DIR}/ aside)${corpusPath !== null && !ownPath(outboardRoot, corpusPath) && corpusPath.startsWith(`${outboardRoot}/`) ? `, apart from the corpus inside it` : ""}.`,
    conv.thread.agent?.allow === "content" ? "The person who asked may change content only: change corpus entries, claims and assets, never the site's code. If the request needs code, reply with a question saying so, and that someone whose role allows it can ask." : "",
    LABEL_NOTE,
    pageSettingsNote(outboardRoot),
    manages ? SETTINGS_NOTE : "",
    "If it asks for a new page, choose a path no page uses yet (lowercase words joined by hyphens, like /careers) and build it as a new-page request is built: corpus entries and claims first when the site has a corpus, then the page in the site's own code, reusing its components and layout; say the page's path in your reply. Outboard adds the release's preview link to your reply, so don't write one.",
    "",
    "The conversation:",
    JSON.stringify(conv.thread.comments.map((c) => ({ author: c.author, kind: c.kind ?? "person", body: c.body, at: c.at })), null, 2),
  ]
    .filter((l) => l !== "")
    .join("\n");
}

class ToolFailure extends Error {}

const BEFORE_BUILD = "This is the draft's newest build with the content you changed swapped in, as everyone signed in sees it now; its own build is on its way.";

/** The commit a deployment of the site was built from (`/api/build`), or null. */
export async function servedCommit(doFetch: typeof fetch, origin: string, basePath: string): Promise<string | null> {
  try {
    const res = await doFetch(`${origin}${basePath}/api/build`, { headers: { Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const commit = ((await res.json()) as { commit?: unknown }).commit;
    // A commit, or (a store without commits, in tests) a revision it reads.
    return typeof commit === "string" && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(commit) && !commit.includes("..") ? commit : null;
  } catch {
    return null;
  }
}

/** What the corpus says the page shows now of what changed since its build, for the model to check. */
export function describeLive(changes: LiveChanges): string {
  const quote = (s: string) => `“${s.length > 300 ? `${s.slice(0, 300)}…` : s}”`;
  const lines = ["What changed in the content since that build, from the corpus:"];
  for (const e of changes.entries) {
    const a = e.before as EntryDoc;
    const b = e.after as EntryDoc;
    if (a.kind === "claim" && b.kind === "claim") {
      if (a.value !== b.value) lines.push(`- ${e.id} value: ${quote(a.value)} → ${quote(b.value)}`);
      if (a.statement !== b.statement) lines.push(`- ${e.id} statement: ${quote(a.statement)} → ${quote(b.statement)}`);
    } else if ((a.kind === "json" || a.kind === "markdown") && (b.kind === "json" || b.kind === "markdown")) {
      const now = new Map(b.fields.map((f) => [f.path, f.value]));
      for (const f of a.fields) {
        const v = now.get(f.path);
        if (v === undefined) lines.push(`- ${e.id} › ${f.path}: taken out (was ${quote(f.value)})`);
        else if (v !== f.value) lines.push(`- ${e.id} › ${f.path}: ${quote(f.value)} → ${quote(v)}`);
      }
      const was = new Set(a.fields.map((f) => f.path));
      for (const f of b.fields) if (!was.has(f.path)) lines.push(`- ${e.id} › ${f.path}: added, ${quote(f.value)}`);
      if (a.kind === "markdown" && b.kind === "markdown" && a.body !== b.body) lines.push(`- ${e.id} body now reads:\n${b.body.slice(0, 2000)}`);
    } else if (a.kind === "page" && b.kind === "page") {
      if (a.title !== b.title) lines.push(`- ${e.id} title: ${quote(a.title)} → ${quote(b.title)}`);
      if (a.description !== b.description) lines.push(`- ${e.id} description: ${quote(a.description)} → ${quote(b.description)}`);
      if (a.body !== b.body) lines.push(`- ${e.id} body now reads:\n${b.body.slice(0, 2000)}`);
    } else lines.push(`- ${e.id} changed`);
  }
  return lines.join("\n");
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** An inspection as the model reads it: plain lines, the numbers that matter first. */
export function describeInspection(found: Inspection, selector: string, note?: string): string {
  const lines = [`${found.matches} element${found.matches === 1 ? "" : "s"} match ${selector}${found.matches > found.elements.length ? ` (the first ${found.elements.length} below)` : ""}.`];
  if (note) lines.push(note);
  const { loaded, failed } = found.stylesheets;
  lines.push(failed.length ? `Stylesheets: ${loaded} loaded, ${failed.length} failed to load (${failed.slice(0, 3).join(", ")}) — the page renders without them.` : `Stylesheets: ${loaded} loaded. Fonts: ${found.fonts}.`);
  found.elements.forEach((el, i) => {
    lines.push("", `${i + 1}. ${el.element}${el.text ? ` “${el.text}”` : ""}`);
    lines.push(`   box: ${el.box.width}×${el.box.height} at ${el.box.x},${el.box.y}`);
    if (el.parent) lines.push(`   parent: ${el.parent.element} (display ${el.parent.display})`);
    lines.push(`   before it: ${el.previous ? `${el.previous.element}, ${el.previous.gap}px gap` : "nothing"}; after it: ${el.next ? `${el.next.element}, ${el.next.gap}px gap` : "nothing"}`);
    lines.push(`   computed: ${Object.entries(el.styles).map(([k, v]) => `${k}: ${v}`).join("; ")}`);
    if (el.rules.length) lines.push("   rules that apply (last wins):", ...el.rules.map((r) => `     ${r}`));
  });
  return lines.join("\n");
}

const dec = new TextDecoder();
const enc = new TextEncoder();

function cleanPath(raw: unknown): string {
  if (typeof raw !== "string") throw new ToolFailure("`path` must be a repo-relative path.");
  const p = raw.trim().replace(/^\.?\/+/, "");
  const parts = p.split("/");
  if (p === "" || parts.some((x) => x === "" || x === "." || x === "..")) throw new ToolFailure(`“${raw}” isn’t a repo-relative path.`);
  return p;
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function imageType(bytes: Uint8Array): "image/png" | "image/webp" | "image/jpeg" {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  return "image/webp";
}

const MAX_ATTACHED_TEXT = 40_000;
const MODEL_IMAGE_BYTES = 5 * 1024 * 1024;

/** What people attached to the thread, for the model to read:
 *  pictures as images, PDFs as documents, text files as text, and a line
 *  naming anything it can't read so it knows the file is there. */
async function attachedBlocks(svc: OutboardService, scope: string, thread: Thread): Promise<Anthropic.ContentBlockParam[]> {
  const blocks: Anthropic.ContentBlockParam[] = [];
  let images = 0;
  let pdfs = 0;
  for (const c of thread.comments) {
    if (c.kind === "agent" || c.kind === "system") continue;
    for (const name of c.attachments ?? []) {
      const type = fileType(name);
      const bytes = type ? await svc.readFile(scope, name).catch(() => null) : null;
      const label = `${name} (attached by ${c.author} as ${fileLabel(name)})`;
      if (!type || !bytes) continue;
      if (type.kind === "image" && type.type !== "image/avif" && bytes.length <= MODEL_IMAGE_BYTES && images < 12) {
        images++;
        blocks.push({ type: "text", text: `Attached: ${label}` }, { type: "image", source: { type: "base64", media_type: type.type as "image/png", data: bytesToBase64(bytes) } });
      } else if (type.kind === "pdf" && pdfs < 3) {
        pdfs++;
        blocks.push({ type: "text", text: `Attached: ${label}` }, { type: "document", source: { type: "base64", media_type: "application/pdf", data: bytesToBase64(bytes) }, title: fileLabel(name) });
      } else if (type.kind === "text") {
        const text = dec.decode(bytes.subarray(0, MAX_ATTACHED_TEXT));
        blocks.push({ type: "text", text: `Attached: ${label}\n\n${text}${bytes.length > MAX_ATTACHED_TEXT ? `\n… (${bytes.length - MAX_ATTACHED_TEXT} more bytes)` : ""}` });
      } else if (type.kind === "office") {
        // A docx, xlsx or pptx as its words.
        const text = await officeText(bytes, extOf(name)).catch(() => null);
        blocks.push({ type: "text", text: text === null ? `Attached: ${label}, ${bytes.length} bytes — it couldn’t be read; use_attachment can still put it in the repository.` : `Attached: ${label}, its text:\n\n${text}` });
      } else if (type.kind === "video" || type.kind === "audio") {
        blocks.push({ type: "text", text: `Attached: ${label}, a ${type.kind} file of ${bytes.length} bytes. You can't watch or hear it: go by their words, ask what it shows if you need to, and use_attachment puts it on the site.` });
      } else blocks.push({ type: "text", text: `Attached: ${label}, ${bytes.length} bytes — not shown here; use_attachment can still put it in the repository.` });
    }
  }
  return blocks;
}

/** A link read for the model: its words, or a PDF or picture as itself. */
export function linkBlocks(read: LinkRead): Anthropic.ContentBlockParam[] {
  if (!read.ok) return [{ type: "text", text: `Link ${read.url} couldn’t be read: ${read.error}` }];
  const head = `Link ${read.url}${read.title ? ` (${read.title})` : ""}`;
  if (read.kind === "pdf") return [{ type: "text", text: head }, { type: "document", source: { type: "base64", media_type: "application/pdf", data: bytesToBase64(read.bytes) }, title: (read.title ?? "Linked PDF").slice(0, 200) }];
  if (read.kind === "image") return read.bytes.length <= MODEL_IMAGE_BYTES ? [{ type: "text", text: head }, { type: "image", source: { type: "base64", media_type: read.type as "image/png", data: bytesToBase64(read.bytes) } }] : [{ type: "text", text: `${head}: a picture too large to show.` }];
  return [{ type: "text", text: `${head}:\n\n${read.text}` }];
}

/** Google Docs, Sheets and Slides people linked in the thread, read up
 *  front (at most three, side by side) so the agent starts with them;
 *  any other link waits for read_link. */
async function linkedBlocks(thread: Thread, fetcher: typeof fetch): Promise<Anthropic.ContentBlockParam[]> {
  const links = thread.comments.filter((c) => c.kind !== "agent" && c.kind !== "system").flatMap((c) => findLinks(c.body));
  const google = [...new Set(links.filter((l) => googleExport(l)))].slice(0, 3);
  const reads = await Promise.all(google.map((l) => readLink(l, fetcher)));
  return reads.flatMap(linkBlocks);
}

/** A run left `working` this long ago stopped half done (its host stopped it). */
export const STALE_RUN_MS = 10 * 60_000;

const stale = (agent: ThreadAgent): boolean => agent.state === "working" && Date.parse(agent.updatedAt) < Date.now() - STALE_RUN_MS;

/** Take a queued request: working — unless
 *  another run has it, or another run is working on the same element,
 *  when it stays queued and that run hands it on as it ends. Runs start
 *  side by side on other hosts too, so the claim is made only over the
 *  thread file as read: of two runs claiming one thread, one wins.
 *
 *  The claim is answered as soon as it is decided, while its commit is
 *  still being written: the run reads what it needs and puts its first
 *  turn to the model meanwhile, and waits for `written` before it acts
 *  on anything the model says. `written` rejects with StoreChangedError
 *  when another writer changed the thread first. */
interface Claim {
  thread: Thread;
  written: Promise<void>;
}
async function pickUp(svc: OutboardService, agent: AgentConfig, scope: string, number: number, run?: string): Promise<Claim | null> {
  let decided!: (thread: Thread | null) => void;
  const decision = new Promise<Thread | null>((resolve) => (decided = resolve));
  const written = svc.withScope(scope, async () => {
    // The thread file as it is where threads live: for General updates, home, not its draft.
    const read = await svc.store.read(await svc.requireBranch(scope), svc.threadPath(scope, number));
    const t = await svc.thread(scope, number);
    // Its own run, tried again after its host stopped it, takes the thread back without waiting for it to go stale.
    const mine = run !== undefined && t.agent?.state === "working" && t.agent.run === run;
    if (!t.agent || t.agent.id !== agent.id || t.resolved || !(t.agent.state === "queued" || stale(t.agent) || mine)) return decided(null);
    // Stopped while its run was cut off: it is over, not picked up again.
    if (t.agent.state === "working" && t.agent.stopped) {
      decided(null);
      await svc.writeThread({ ...t, agent: { ...t.agent, state: "done", updatedAt: new Date().toISOString() } }, [], commitMessages.stop(number, agent.name), agentAuthor(agent), [], { was: read });
      return;
    }
    const { threads } = await svc.threads(scope);
    if (threads.some((o) => o.number !== number && !o.resolved && o.agent?.state === "working" && !stale(o.agent) && sameElement(o, t))) return decided(null);
    const next = agentStart(t, agent, new Date().toISOString(), run);
    decided(next);
    await svc.writeThread(next, [], commitMessages.start(number, agent.name), agentAuthor(agent), [], { was: read });
  });
  written.catch(() => undefined);
  // A read that failed before anything was decided fails the pick-up, as it always has.
  const thread = await Promise.race([decision, written.then(() => decision)]);
  return thread ? { thread, written } : null;
}

/** The run's claim was lost while its first turn was asked (another writer changed the thread first). */
class LostClaim extends Error {
  constructor(readonly reason: unknown) {
    super("The request changed while it was being picked up.");
  }
}

/** Work one queued request to its reply. Returns the state it ended in, or null when there was nothing to do. */
/** How a run reached its consumer: the milliseconds it spent on the host's queue. */
export interface RunPickup {
  queue?: number;
  /** The run's name on its host, the same each time the host tries it again. */
  run?: string;
}

/** The commits a thread's requests have already made on its draft, oldest
 *  first, as their subjects: what a run that starts over — its host
 *  stopped the last one, or it ran out of turns — and a later request
 *  in the same thread would otherwise not know. Empty for general updates on
 *  the live branch, where there is no draft to read them from. */
async function earlierWork(svc: OutboardService, branch: string, number: number): Promise<string[]> {
  const live = await svc.store.defaultBranch();
  if (branch === live) return [];
  const log = await svc.store.log(live, branch, { paths: false });
  return log.filter((c) => c.subject.includes(`(#${number})`)).slice(-30).map((c) => `${c.subject} — ${c.author.name}`);
}

/** The model's answer to a conversation longer than it can read. */
const TOO_LONG = /prompt is too long|context (window|length)|too many (input )?tokens|exceeds? the (maximum|model)/i;

/** Tools that commit. */
const WRITES = new Set(["edit_file", "write_file", "use_attachment", "bring_in_live_changes", "release_pages"]);

/** Tools that only read, so several asked for in one turn run side by side. */
const READS = new Set(["list_files", "read_file", "search_files", "read_page", "read_link", "check_content"]);

export async function runAgent(deps: AgentDeps, agent: AgentConfig, threadId: string, pickup?: RunPickup, attempt = 1): Promise<"done" | "question" | null> {
  return work(deps, agent, { threadId, ...(pickup ? { pickup } : {}), attempt });
}

/** A request made outside Outboard: a Slack thread that mentioned
 *  the agent. The run reads it as a chat message in a release and answers
 *  through `post`; nothing of the conversation is written to the
 *  repository, only the changes, on a release `start` makes when the first
 *  one is committed (or the one the conversation already has). */
export interface Conversation {
  /** The conversation as the model reads it: its comments are the messages
   *  so far, newest last; `agent.allow` is what the asker's role lets it change. */
  thread: Thread;
  /** Where it was asked, in words: “Slack”. */
  where: string;
  /** The release its changes go to, once there is one. */
  scope: string | null;
  /** The site's open releases, newest first: one the person names can be worked in. */
  releases: { slug: string; name: string }[];
  /** Start the conversation's release (as the person who asked) and answer its slug. */
  start(): Promise<string>;
  /** Work in this open release from now on. */
  use(slug: string): Promise<void>;
  /** Answer there. */
  post(body: string, state: AgentReplyState, options?: string[]): Promise<void>;
}

/** Work a request made outside Outboard to its answer. */
export async function runConversation(deps: AgentDeps, agent: AgentConfig, conv: Conversation): Promise<"done" | "question" | null> {
  return work(deps, agent, { conv });
}

type WorkTarget = { threadId: string; pickup?: RunPickup; attempt: number; conv?: undefined } | { conv: Conversation; threadId?: undefined; pickup?: undefined; attempt?: undefined };

async function work(deps: AgentDeps, agent: AgentConfig, target: WorkTarget): Promise<"done" | "question" | null> {
  const { threadId, pickup, conv } = target;
  const attempt = target.attempt ?? 1;
  const label = conv ? `${conv.where} ${conv.thread.id}` : threadId;
  const svc = deps.service;
  // Where the run's time goes: every model turn, tool and wait, kept with its final reply.
  const began = Date.now();
  const steps: AgentTiming["steps"] = [];
  const timed = async <T>(step: string, work: () => Promise<T>): Promise<T> => {
    const at = Date.now();
    let failed = false;
    try {
      return await work();
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      steps.push({ step, ms: Date.now() - at, ...(failed ? { failed: true as const } : {}) });
    }
  };
  // What the run used, and how it ended when that wasn't with a reply of its own.
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  let turns = 0;
  let endAs: AgentTiming["end"] | undefined;
  const parsed = conv ? { scope: conv.scope ?? "main", number: 0 } : parseThreadId(threadId);
  if (!parsed) return null;
  let { scope } = parsed;
  const { number } = parsed;
  // Where its changes go: the release's branch, or general updates' draft.
  // A conversation with no release yet reads the live site until its first change.
  // Read together: each is a few round trips on a fresh isolate.
  const [settings, firstBranch] = await Promise.all([svc.settings(), conv && !conv.scope ? svc.store.defaultBranch() : svc.workBranch(scope)]);
  let branch = firstBranch;
  /** A conversation's release, started before its first write. */
  const ensureRelease = async () => {
    if (!conv || conv.scope) return;
    scope = await conv.start();
    branch = await svc.workBranch(scope);
  };
  // The site's instructions and the skills this agent may use, as the draft holds them.
  // Read while the thread is picked up; awaited only when the prompt is written.
  const skillsRead = readSkills(svc.store, branch).catch(() => null);
  const earlierRead = conv ? Promise.resolve([] as string[]) : earlierWork(svc, branch, number).catch(() => [] as string[]);

  // Pick it up: working, unless someone else did.
  // Its commit is written while the run reads and asks its first turn.
  const claim = conv ? null : await pickUp(svc, agent, scope, number, pickup?.run);
  if (!conv && !claim) return null;
  const started = conv ? conv.thread : claim!.thread;
  let claimed = !claim;
  const confirmed = async () => {
    if (claimed || !claim) return;
    try {
      await claim.written;
      claimed = true;
    } catch (error) {
      throw new LostClaim(error);
    }
  };

  const corpusPath = deps.corpus?.repoPath ?? null;
  const pageUrl = `${deps.siteOrigin}${started.page.path}`;
  const allow = started.agent?.allow ?? "anything";
  // Outboard's own settings are in reach only when the person who asked manages
  // Outboard, and never for a task's run: its words may be answering anyone's comment.
  const asker = settings.users.find((u) => u.handle === started.agent?.requestedBy);
  const asked = [...started.comments].reverse().find((c) => !c.kind);
  const manages = !!asker && roleOf(settings.config, asker).manage && !started.task && !asked?.task;
  const author = agentAuthor(agent);
  const tag = conv ? conv.where : `#${number}`;

  const first: Anthropic.ContentBlockParam[] = [{ type: "text", text: conv ? conversationText(conv, branch, corpusPath, svc.root, manages) : requestText(started, branch, pageUrl, corpusPath, svc.root, await earlierRead, manages) }];
  if (started.screenshot) {
    const shot = await svc.readFile(scope, started.screenshot).catch(() => null);
    if (shot) first.push({ type: "image", source: { type: "base64", media_type: imageType(shot), data: bytesToBase64(shot) } });
  }
  const [attached, linked] = await Promise.all([attachedBlocks(svc, scope, started), linkedBlocks(started, deps.fetch)]);
  first.push(...attached, ...linked);
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: first }];
  const skillSet = await skillsRead;
  const system: Anthropic.TextBlockParam[] = [{ type: "text", text: systemPrompt(agent, settings.config.site.name, skillSet ? skillsPrompt(skillSet, skillsFor(skillSet.skills, agent.skills)) : ""), cache_control: { type: "ephemeral" } }];

  const writable = (path: string) => {
    if (keptPath(svc.root, path)) throw new ToolFailure(`${path} is Outboard’s own file; reply in the thread instead.`);
    if (SKIP_DIR.test(path) || SECRET_FILE.test(path)) throw new ToolFailure(`${path} isn’t a file to change.`);
    // The site's instructions and skills are an admin's, changed in Settings › Skills.
    if (isSkillPath(path)) throw new ToolFailure(`${path} is one of the site's skills, which an admin changes in Settings › Skills. Follow it; if it needs changing, say so in your reply.`);
    if (allow === "content" && (corpusPath === null || !(corpusPath === "" || path.startsWith(`${corpusPath}/`)))) throw new ToolFailure(`The person who asked may change content only, and ${path} is outside the corpus. Reply with a question instead.`);
  };
  // What this run read of the draft's files: a write puts its copy down
  // only over what it read, as other runs on the same draft commit too.
  const seen = new Map<string, Uint8Array>();
  const commitText = async (path: string, text: string, message: string, was?: Uint8Array | null) => {
    // The before picture is of the page without this change.
    await timed("wait: before picture", () => baseline);
    await ensureRelease();
    const subject = (message.trim().split("\n")[0] || `Update ${path}`).slice(0, 120);
    const content = enc.encode(text);
    await svc.store.commit(branch, [{ path, content, ...(was !== undefined ? { was } : {}) }], subject.includes(tag) ? subject : `${subject} (${tag})`, author);
    committed = true;
    if (!swappable(path)) needsBuild = true;
    seen.set(path, content);
    writes++;
    deps.onWrite?.();
  };
  const changedMeanwhile = (path: string) => new ToolFailure(`${path} changed while you worked: another request on this draft committed to it. Nothing was written. Read it again and make your change on what it holds now.`);
  // Every picture and inspection renders in the commenter's colour scheme,
  // so the after picture matches the comment's own screenshot.
  const scheme: Pick<CaptureRequest, "colorScheme"> = started.meta.colorScheme === "dark" || started.meta.colorScheme === "light" ? { colorScheme: started.meta.colorScheme } : {};
  // The draft's pages: the site locally, its preview build on a hosted site.
  // A run waits for a build of its newest commit once: a wait that
  // ran out isn't sat through again for the same commits — one run waited
  // four minutes to read the page and four more for its after picture.
  let writes = 0;
  let waitedOut = -1;
  const pages = async (wait = true): Promise<PageSource> => {
    if (!deps.pages) return { origin: deps.siteOrigin };
    const waiting = wait && waitedOut !== writes;
    const at = writes;
    const source = await deps.pages(branch, waiting);
    if (waiting && source.note) waitedOut = at;
    return source;
  };
  const shoot = async (source: PageSource, path: string, selector?: string, view?: Pick<CaptureRequest, "width" | "height" | "scroll">, script?: string): Promise<Uint8Array> => {
    const url = new URL(path, `${source.origin}/`).href;
    try {
      return await deps.capturer.capture({ url, ...(selector ? { selector } : {}), ...view, ...(script ? { script } : {}), ...scheme });
    } catch (error) {
      if (error instanceof CaptureUnavailable) throw new ToolFailure("Screenshots aren’t available on this server.");
      if (error instanceof CaptureIncomplete) throw error;
      throw new ToolFailure(`Couldn’t capture ${path}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    }
  };
  // Content the run changed shows before its build: the draft's
  // newest build, with the corpus changes since swapped in as every
  // signed-in overlay swaps them. Null when only a build can show
  // what changed — code, an asset, a block added or moved — or the newest
  // build is already the draft's.
  let needsBuild = false;
  const swappable = (path: string) => corpusPath !== null && (corpusPath === "" || path.startsWith(`${corpusPath}/`)) && /\.(json|md)$/.test(path) && !path.startsWith(`${corpusPath ? `${corpusPath}/` : ""}assets/`);
  const livePages = async (): Promise<{ source: PageSource; changes: LiveChanges; script: string } | null> => {
    if (!committed || needsBuild || !deps.corpus || !deps.pages) return null;
    const source = await pages(false);
    if (!source.note) return null;
    const from = await servedCommit(deps.fetch, source.origin, deps.basePath);
    if (!from) return null;
    const changes = await liveChanges(svc.store, deps.corpus, branch, from).catch(() => null);
    if (!changes || changes.code || changes.entries.length === 0 || changes.entries.some((e) => e.build || !e.before || !e.after)) return null;
    return { source: { origin: source.origin }, changes, script: liveScript(`${source.origin}${deps.basePath}/live.js`, changes.entries) };
  };
  /** A picture of the draft: before its build when the run's changes can show that way, else once it has built. */
  const shootDraft = async (path: string, selector?: string, view?: Pick<CaptureRequest, "width" | "height" | "scroll">): Promise<{ png: Uint8Array; source: PageSource; live?: true }> => {
    const live = await livePages().catch(() => null);
    if (live) {
      try {
        return { png: await shoot(live.source, path, selector, view, live.script), source: live.source, live: true };
      } catch (error) {
        if (!(error instanceof CaptureIncomplete)) throw error;
        // Not all of it shows word for word: wait for the build, as before.
      }
    }
    const source = await timed("wait: preview build", () => pages());
    return { png: await timed("capture", () => shoot(source, path, selector, view)), source };
  };
  const capture = async (path: string, selector?: string, view?: Pick<CaptureRequest, "width" | "height" | "scroll">): Promise<Uint8Array> => (await shootDraft(path, selector, view)).png;

  // Why the draft's build failed, when the host says: told once per
  // failure, with the note that the pages shown are an older build's.
  let toldLog = "";
  const noted = (source: PageSource): string | undefined => {
    if (!source.note || !source.log || source.log === toldLog) return source.note;
    toldLog = source.log;
    return `${source.note} The build failed with these lines, from the host’s log; fix what they name:\n${source.log}`;
  };

  let ended: "done" | "question" | null = null;
  // The page as the comment saw it — its size and scroll — so the after
  // picture pairs with the comment's own screenshot.
  const commentView = (): Pick<CaptureRequest, "width" | "height" | "scroll"> => {
    const { viewport, scroll } = started.meta;
    return { ...(viewport ? { width: viewport.width, height: viewport.height } : {}), ...(scroll ? { scroll } : {}) };
  };
  // The thread's page as it was before this run changed anything, framed as
  // the after picture will be: taken while the model reads, without
  // waiting for a build, and only when the draft's newest build is what it
  // shows. An after picture identical to it means the change didn't show.
  const pictured = !isChat(started) && !started.request;
  const baseline: Promise<Uint8Array | null> = pictured
    ? pages(false)
        .then((source) => (source.note ? null : shoot(source, started.page.path, undefined, commentView())))
        .catch(() => null)
    : Promise.resolve(null);
  let committed = false;
  let warnedSame = false;
  // The thread's page as view_page last framed it for the comment: the
  // after picture when nothing was committed since.
  let viewed: { png: Uint8Array; source: PageSource; writes: number } | null = null;
  const SAME_PAGE = "the page, framed as the comment saw it, looks exactly as it did before your changes, so the change doesn't show there. Check it with inspect_element (does your rule's selector match anything? did the computed value change?) and view_page, fix it, then reply again. If the change is meant to be elsewhere on the page, reply with `screenshot` showing it; if you can't make it show, reply with state question and say so.";
  const fileName = (id: string, image: Uint8Array) => `${number}.${id}.${imageType(image) === "image/png" ? "png" : "webp"}`;
  // The reply is posted the moment it is written, and its picture added to
  // it after: the change on the page, then the words, then the rest.
  // A picture already in hand (view_page's, nothing committed since) goes
  // with the reply as before.
  const reply = async (body: string, state: AgentReplyState, shot?: { path: string; selector?: string }, resolve = false, options?: string[]) => {
    // A conversation outside Outboard is answered there, and nothing is kept.
    if (conv) {
      await conv.post(body, state, options);
      if (state !== "progress") ended = state;
      return;
    }
    // A reply that changed nothing shows no page: its picture would only repeat the comment's own.
    const kept = state === "done" && !shot && writes > 0 && viewed && viewed.writes === writes ? viewed : null;
    // The page looks exactly as it did before the change: say so once, before anyone is told it's done.
    const unchanged = async (png: Uint8Array, source: PageSource) => {
      const before = committed && !warnedSame && !source.note ? await baseline : null;
      return !!before && sameBytes(before, png);
    };
    if (kept && (await unchanged(kept.png, kept.source))) {
      warnedSame = true;
      throw new ToolFailure(`Not posted: ${SAME_PAGE}`);
    }
    let posted: { id: string; resolvedByThis: boolean } | null = null;
    await svc.withScope(scope, async () => {
      const t = await svc.thread(scope, number);
      const name = kept ? fileName(nextCommentId(t.comments), kept.png) : undefined;
      // Asked again while this ran: the thread stays queued, and the runner picks it up next.
      const askedAgain = t.agent?.id === agent.id && t.agent.state === "queued";
      const said = agentReply(t, agent, body.slice(0, 20_000), state, new Date().toISOString(), name, resolve && !askedAgain, options);
      const replied = askedAgain && said.thread.agent ? { ...said, thread: { ...said.thread, agent: { ...said.thread.agent, state: "queued" as const } } } : said;
      const next = state === "progress" || !replied.thread.agent ? replied.thread : { ...replied.thread, agent: { ...replied.thread.agent, timing: { queued: Math.max(0, began - Date.parse(t.agent?.requestedAt ?? new Date(began).toISOString())), ...(pickup?.queue !== undefined ? { queue: pickup.queue } : {}), ms: Date.now() - began, steps: [...steps], turns, usage: { ...usage }, end: endAs ?? state } } };
      await svc.writeThread(next, kept && name ? [{ name, bytes: kept.png }] : [], commitMessages.reply(number), author);
      posted = { id: said.comment.id, resolvedByThis: resolve && !askedAgain && state === "done" && !t.resolved };
    });
    if (state === "progress") return;
    ended = state;
    if (kept || (state !== "done" && !shot) || (!shot && writes === 0)) return;
    // Its picture, now that the reply is read.
    const taken = await timed("after picture", () => (shot ? shootDraft(shot.path, shot.selector, !shot.selector && shot.path === started.page.path ? commentView() : undefined) : shootDraft(started.page.path, undefined, commentView()))).catch(() => null);
    if (!taken || !posted) return;
    const { id, resolvedByThis } = posted as { id: string; resolvedByThis: boolean };
    const same = !shot && (await unchanged(taken.png, taken.source));
    if (same) warnedSame = true;
    let reopened = false;
    await svc
      .withScope(scope, async () => {
        const t = await svc.thread(scope, number);
        if (!t.comments.some((c) => c.id === id)) return;
        if (same) {
          // The change doesn't show: the request is open again, unless someone has since asked for more or settled it themselves.
          if (t.agent?.id !== agent.id || t.agent.state !== "done") return;
          const stillResolvedByThis = resolvedByThis && t.resolved?.by === agent.id;
          reopened = true;
          await svc.writeThread({ ...t, agent: { ...t.agent, state: "working", updatedAt: new Date().toISOString() }, ...(stillResolvedByThis ? { resolved: null } : {}) }, [], commitMessages.reply(number), author);
          return;
        }
        const name = fileName(id, taken.png);
        const timing = t.agent?.id === agent.id && t.agent.timing ? { ...t.agent.timing, steps: [...steps] } : undefined;
        await svc.writeThread({ ...t, comments: t.comments.map((c) => (c.id === id ? { ...c, attachments: [...(c.attachments ?? []), name] } : c)), ...(t.agent && timing ? { agent: { ...t.agent, timing } } : {}) }, [{ name, bytes: taken.png }], commitMessages.picture(number), author);
      })
      .catch(() => undefined);
    if (reopened) {
      ended = null;
      throw new ToolFailure(`Your reply is posted, but ${SAME_PAGE}`);
    }
  };

  const checkContent = async (): Promise<string> => {
    const result = await checkCorpus(svc.store, branch, deps.corpus!);
    if (result.errors === 0) return `The corpus passes (${result.warnings} warning${result.warnings === 1 ? "" : "s"}).`;
    return `${result.errors} error${result.errors === 1 ? "" : "s"}:\n${result.problems
      .filter((p) => p.severity === "error")
      .map((p) => `- ${p.file}${p.path ? ` › ${p.path}` : ""}: ${p.message} [${p.rule}]`)
      .join("\n")}`;
  };
  /** What a commit answers: for a corpus file, the content check with it, so the model needn't spend a turn asking. */
  const committedTo = async (path: string): Promise<string> => {
    const done = `Committed the change to ${path} on ${branch}.`;
    if (!deps.corpus || !swappable(path)) return done;
    const check = await timed("content check", checkContent).catch(() => null);
    return check ? `${done}\nContent check: ${check}` : done;
  };

  const run = async (name: string, input: Record<string, unknown>): Promise<Anthropic.ToolResultBlockParam["content"]> => {
    switch (name) {
      case "list_files": {
        const dir = typeof input.dir === "string" ? input.dir.trim().replace(/^\.?\/+|\/+$/g, "") : "";
        if (dir.split("/").includes("..")) throw new ToolFailure("`dir` must be inside the repository.");
        const files = (await svc.store.tree(branch, dir)).filter((f) => !SKIP_DIR.test(f) && !keptPath(svc.root, f));
        if (files.length === 0) return `Nothing under ${dir || "the repository"}.`;
        return files.length > 400 ? `${files.slice(0, 400).join("\n")}\n… and ${files.length - 400} more: narrow the directory.` : files.join("\n");
      }
      case "read_file": {
        const path = cleanPath(input.path);
        // What list_files and search_files leave out, read_file refuses: a checked-out
        // draft is read from the working tree, where .env and .outboard hold secrets.
        if (SKIP_DIR.test(path) || SECRET_FILE.test(path)) throw new ToolFailure(`${path} isn’t a file to read.`);
        const from = input.live === true ? await svc.store.defaultBranch() : branch;
        const bytes = await svc.store.read(from, path);
        if (!bytes) throw new ToolFailure(`There is no file ${path} on ${from}.`);
        if (from === branch) seen.set(path, bytes);
        if (!TEXT_FILE.test(path) && bytes.includes(0)) return `${path} is a binary file (${bytes.length} bytes).`;
        const all = dec.decode(bytes).split("\n");
        const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);
        const start = Math.max(1, int(input.from) ?? 1);
        const to = Math.min(all.length, int(input.to) ?? all.length);
        if (start > all.length || to < start) throw new ToolFailure(`${path} has ${all.length} line${all.length === 1 ? "" : "s"}; lines ${start}–${int(input.to) ?? all.length} aren’t in it.`);
        // As many whole lines as fit.
        const out: string[] = [];
        let size = 0;
        let last = start - 1;
        for (let n = start; n <= to; n++) {
          const line = `${String(n).padStart(4)}  ${all[n - 1]}`;
          if (out.length > 0 && size + line.length > MAX_READ) break;
          out.push(line.length > MAX_READ ? `${line.slice(0, MAX_READ)}…` : line);
          size += line.length + 1;
          last = n;
        }
        const whole = start === 1 && last === all.length;
        return `${out.join("\n")}${whole ? "" : `\n… (lines ${start}–${last} of ${all.length}${last < to ? `; read on with from: ${last + 1}` : ""})`}`;
      }
      case "search_files": {
        const needle = typeof input.text === "string" ? input.text.toLowerCase() : "";
        if (needle.trim().length < 2) throw new ToolFailure("Search for at least two characters.");
        const dir = typeof input.dir === "string" ? input.dir.trim().replace(/^\.?\/+|\/+$/g, "") : "";
        const files = (await svc.store.tree(branch, dir)).filter((f) => TEXT_FILE.test(f) && !SKIP_DIR.test(f) && !keptPath(svc.root, f)).slice(0, 3000);
        const hits: string[] = [];
        // Read in batches, several asked at once: one file at a time
        // over GitHub made a first search of the repository take 20 seconds.
        const BATCH = 100;
        const AHEAD = 4;
        const batches: string[][] = [];
        for (let i = 0; i < files.length; i += BATCH) batches.push(files.slice(i, i + BATCH));
        const loading: Promise<(Uint8Array | null)[]>[] = [];
        const load = (b: string[]) => (async () => {
          await svc.store.prefetch?.(branch, b).catch(() => {});
          return Promise.all(b.map((f) => svc.store.read(branch, f).catch(() => null)));
        })();
        for (let n = 0; n < batches.length && hits.length < 40; n++) {
          for (let k = loading.length; k < Math.min(batches.length, n + AHEAD); k++) loading.push(load(batches[k]!));
          const read = await loading[n]!;
          batches[n]!.forEach((f, j) => {
            const bytes = read[j];
            if (!bytes || bytes.length > 400_000 || hits.length >= 40) return;
            const lines = dec.decode(bytes).split("\n");
            for (let i = 0; i < lines.length && hits.length < 40; i++) if (lines[i]!.toLowerCase().includes(needle)) hits.push(`${f}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
          });
        }
        return hits.length ? hits.join("\n") : `“${input.text}” isn’t in any text file${dir ? ` under ${dir}` : ""}.`;
      }
      case "edit_file": {
        const path = cleanPath(input.path);
        writable(path);
        const oldText = typeof input.old_text === "string" ? input.old_text : "";
        const newText = typeof input.new_text === "string" ? input.new_text : "";
        if (oldText === "") throw new ToolFailure("`old_text` is empty; use write_file for a new file.");
        // The replacement is made on the file as it is at the commit: when
        // another run committed to it meanwhile, it is made again on theirs.
        for (let attempt = 1; ; attempt++) {
          const bytes = await svc.store.read(branch, path);
          if (!bytes) throw new ToolFailure(`There is no file ${path} on ${branch}.`);
          const text = dec.decode(bytes);
          const at = text.indexOf(oldText);
          if (at === -1) throw attempt > 1 ? changedMeanwhile(path) : new ToolFailure(`\`old_text\` isn’t in ${path}. Read the file again and copy the text exactly.`);
          if (text.indexOf(oldText, at + 1) !== -1) throw new ToolFailure(`\`old_text\` appears more than once in ${path}; include more around it.`);
          try {
            await commitText(path, text.slice(0, at) + newText + text.slice(at + oldText.length), String(input.message ?? ""), bytes);
          } catch (error) {
            if (error instanceof StoreChangedError && attempt < 3) continue;
            if (error instanceof StoreChangedError) throw changedMeanwhile(path);
            throw error;
          }
          return committedTo(path);
        }
      }
      case "write_file": {
        const path = cleanPath(input.path);
        writable(path);
        if (typeof input.content !== "string") throw new ToolFailure("`content` must be the file's text.");
        if (input.content.length > 400_000) throw new ToolFailure("That file is too large to write in one go.");
        // Over what it read, if it read it: a copy written from memory of an older file would undo another run's change.
        await commitText(path, input.content, String(input.message ?? ""), seen.get(path)).catch((error) => Promise.reject(error instanceof StoreChangedError ? changedMeanwhile(path) : error));
        return committedTo(path);
      }
      case "read_page": {
        const path = typeof input.path === "string" && input.path.startsWith("/") ? input.path : null;
        if (!path) throw new ToolFailure("`path` must start with /.");
        const live = await livePages().catch(() => null);
        const source = live?.source ?? (await pages());
        const said = live ? undefined : noted(source);
        const note = live ? `\n(${BEFORE_BUILD})\n\n${describeLive(live.changes)}` : said ? `\n(${said})` : "";
        let res: Response;
        try {
          res = await deps.fetch(`${source.origin}${path}`, { headers: { Accept: "text/html", "X-Outboard-Crawl": "1" }, signal: AbortSignal.timeout(10_000) });
        } catch (error) {
          throw new ToolFailure(`Couldn’t reach ${path}: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (!res.ok) return `${path} answers ${res.status}.${note}`;
        const page = readPage(await res.text(), path);
        return `Title: ${page.title}${page.label ? `\nName in Outboard: ${page.label}` : ""}\nCorpus entries shown: ${page.entries.join(", ") || "none"}${note}\n\n${page.text.slice(0, 8000)}`;
      }
      case "view_page": {
        const path = typeof input.path === "string" && input.path.startsWith("/") ? input.path : null;
        if (!path) throw new ToolFailure("`path` must start with /.");
        const selector = typeof input.selector === "string" && input.selector.trim() ? input.selector : undefined;
        const framed = !selector && path === started.page.path;
        const { png, source, live } = await shootDraft(path, selector, framed ? commentView() : undefined);
        if (framed) viewed = { png, source, writes };
        const note = live ? BEFORE_BUILD : noted(source);
        return [
          { type: "image", source: { type: "base64", media_type: imageType(png), data: bytesToBase64(png) } },
          { type: "text", text: `${path}${selector ? ` (${selector})` : ""} as it renders now on the draft${!selector && path === started.page.path ? ", framed as the comment saw it" : ""}.${note ? ` ${note}` : ""}` },
        ];
      }
      case "inspect_element": {
        const path = typeof input.path === "string" && input.path.startsWith("/") ? input.path : null;
        if (!path) throw new ToolFailure("`path` must start with /.");
        const selector = typeof input.selector === "string" ? input.selector.trim() : "";
        if (!selector) throw new ToolFailure("`selector` is required.");
        if (!deps.capturer.inspect) throw new ToolFailure("Inspecting the page isn’t available on this server; use view_page.");
        const inspect = deps.capturer.inspect.bind(deps.capturer);
        const properties = Array.isArray(input.properties) ? input.properties.filter((p): p is string => typeof p === "string" && /^-{0,2}[a-z][a-z0-9-]*$/i.test(p)).slice(0, 30) : undefined;
        const view = path === started.page.path ? commentView() : {};
        const ask = (source: PageSource, script?: string) => inspect({ url: new URL(path, `${source.origin}/`).href, selector, ...(properties?.length ? { properties } : {}), ...(view.width ? { width: view.width } : {}), ...(view.height ? { height: view.height } : {}), ...(script ? { script } : {}), ...scheme });
        let found: Inspection;
        let source: PageSource;
        try {
          const live = await livePages().catch(() => null);
          const before = live ? await ask(live.source, live.script).catch((error) => (error instanceof CaptureIncomplete ? null : Promise.reject(error))) : null;
          if (live && before) {
            found = before;
            source = { ...live.source, note: BEFORE_BUILD };
          } else {
            source = await pages();
            found = await ask(source);
          }
        } catch (error) {
          if (error instanceof CaptureUnavailable) throw new ToolFailure("Inspecting the page isn’t available on this server; use view_page.");
          throw new ToolFailure(`Couldn’t inspect ${path}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
        }
        return describeInspection(found, selector, source.note === BEFORE_BUILD ? source.note : noted(source));
      }
      case "use_attachment": {
        const file = typeof input.file === "string" ? input.file : "";
        if (conv) throw new ToolFailure(`Nothing is attached here: ask for the file to be attached in Outboard, or for a link to it.`);
        const t = await svc.thread(scope, number);
        if (!t.comments.some((c) => c.attachments?.includes(file))) throw new ToolFailure(`“${file}” isn’t attached to this thread. Use a stored name from its files.`);
        const path = cleanPath(input.path);
        writable(path);
        const bytes = await svc.readFile(scope, file);
        if (!bytes) throw new ToolFailure(`${file} is missing from the thread’s files.`);
        const subject = (String(input.message ?? "").trim().split("\n")[0] || `Add ${path}`).slice(0, 120);
        await timed("wait: before picture", () => baseline);
        committed = true;
        needsBuild = true;
        await svc.store.commit(branch, [{ path, content: bytes }], subject.includes(tag) ? subject : `${subject} (${tag})`, author);
        writes++;
        deps.onWrite?.();
        return `Committed ${fileLabel(file)} as ${path} on ${branch} (${bytes.length} bytes).`;
      }
      case "read_link": {
        const url = typeof input.url === "string" ? input.url.trim() : "";
        if (!/^https?:\/\//i.test(url)) throw new ToolFailure("`url` must be an http(s) link.");
        const read = await readLink(url, deps.fetch);
        if (!read.ok) throw new ToolFailure(read.error);
        return linkBlocks(read) as Anthropic.ToolResultBlockParam["content"];
      }
      case "check_content": {
        if (!deps.corpus) return "This site has no corpus to check.";
        return checkContent();
      }
      case "bring_in_live_changes": {
        await ensureRelease();
        if (scope === "main" && !svc.draftsGeneral) return "This request is in general updates, which are the live site already.";
        try {
          const { files } = await svc.bringLive(scope, author);
          deps.onWrite?.();
          if (files.length > 0) needsBuild = true;
          return files.length === 0 ? "The release already had everything the live site has." : `Brought in ${files.length} file${files.length === 1 ? "" : "s"} the live site changed: ${files.slice(0, 20).join(", ")}${files.length > 20 ? ", …" : ""}.`;
        } catch (error) {
          if (error instanceof HttpError) throw new ToolFailure(error.message);
          throw error;
        }
      }
      case "release_pages": {
        const paths = (v: unknown) => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string" && p !== deps.basePath && !p.startsWith(`${deps.basePath}/`)) : []);
        const add = paths(input.add);
        const remove = paths(input.remove);
        let note = "";
        if (add.length + remove.length > 0) {
          await ensureRelease();
          try {
            const done = await svc.keepPages(scope, { add, remove }, author);
            note = `${done.added.length + done.removed.length === 0 ? "Nothing changed: those pages were already as asked." : [done.added.length ? `Added ${done.added.join(", ")}.` : "", done.removed.length ? `Took out ${done.removed.join(", ")}.` : ""].filter(Boolean).join(" ")}\n`;
          } catch (error) {
            if (error instanceof HttpError) throw new ToolFailure(error.message);
            throw error;
          }
        }
        if (conv && !conv.scope) return `${note}There's no release yet: it starts with your first change.`;
        const pages = deps.releasePages ? await deps.releasePages(scope) : (await svc.keptPages(scope)).map((path) => ({ path, status: null, kept: true, comments: 0 }));
        if (pages.length === 0) return `${note}The release has no pages yet.`;
        return `${note}${pages.map((p) => `${p.path}${p.status ? ` (${p.status})` : ""}${p.kept ? " [added by hand]" : ""}${p.comments ? ` — ${p.comments} open comment${p.comments === 1 ? "" : "s"}` : ""}`).join("\n")}`;
      }
      case "run_qa": {
        if (!deps.qa) throw new ToolFailure("QA can't run here.");
        const target = input.release === true ? ("release" as const) : { path: typeof input.path === "string" && input.path ? input.path : started.page.path };
        if (conv && !conv.scope && target === "release") return "There's no release yet: it starts with your first change.";
        try {
          return await deps.qa(scope, target, agent);
        } catch (error) {
          if (error instanceof HttpError) throw new ToolFailure(error.message);
          throw error;
        }
      }
      case "read_settings":
      case "save_settings":
      case "save_skill": {
        if (!manages) throw new ToolFailure(`There is no tool “${name}”.`);
        try {
          if (name === "save_skill") {
            await ensureRelease();
            const set = await readSkills(svc.store, branch);
            const id = typeof input.id === "string" && input.id.trim() ? input.id.trim() : null;
            const at = id ? set.skills.find((k) => k.id === id) : undefined;
            const before = at ? await svc.store.read(branch, at.path) : null;
            const edit = editSkill(set, id, input, before ? new TextDecoder().decode(before) : null);
            if (!edit.ok) throw new ToolFailure(edit.error);
            await svc.store.commit(branch, edit.changes, `${edit.message} (${tag})`, author);
            return `Saved the skill “${edit.id}” on ${branch}: it shows in Settings › Skills.`;
          }
          if (name === "save_settings") {
            const patch = { ...(input.agents !== undefined ? { agents: input.agents } : {}), ...(input.tasks !== undefined ? { tasks: input.tasks } : {}), ...(input.prompts !== undefined ? { prompts: input.prompts as Record<string, unknown> } : {}), ...(input.theme !== undefined ? { theme: input.theme } : {}) };
            if (Object.keys(patch).length === 0) throw new ToolFailure("Give the part that changes: agents, tasks, prompts or theme.");
            // A new task is its asker's: its runs are their message.
            await svc.saveSettings(patch, settings.users.flatMap((u) => [u.handle, ...(u.formerly ?? [])]), author, new Map(), asker!.handle);
            return `Saved: ${Object.keys(patch).join(", ")}. It is in effect now, for everyone.`;
          }
          const [now, set] = await Promise.all([svc.editableSettings(), readSkills(svc.store, branch)]);
          return JSON.stringify({ agents: now.agents, tasks: now.tasks, prompts: Object.fromEntries(Object.entries(now.prompts).map(([id, p]) => [id, { value: p.value, custom: p.custom }])), theme: now.theme, skills: set.skills.map((k) => ({ id: k.id, description: k.description })) }, null, 2);
        } catch (error) {
          if (error instanceof HttpError) throw new ToolFailure(error.message);
          throw error;
        }
      }
      case "use_release": {
        if (!conv) throw new ToolFailure("There is no tool “use_release”.");
        const slug = typeof input.release === "string" ? input.release.trim() : "";
        const open = conv.releases.find((r) => r.slug === slug);
        if (!open) throw new ToolFailure(`“${slug}” isn’t an open release. Open ones: ${conv.releases.map((r) => `${r.slug} (“${r.name}”)`).join(", ") || "none"}.`);
        if (conv.scope === slug) return `Already working in “${open.name}”.`;
        if (writes > 0) throw new ToolFailure(`You've already committed to ${branch} in this request; finish it there, and ask the person to name the release in a new message.`);
        await conv.use(slug);
        scope = slug;
        branch = await svc.workBranch(slug);
        return `Working in “${open.name}” now: commit on ${branch}.`;
      }
      case "reply": {
        const body = typeof input.body === "string" ? input.body.trim() : "";
        if (!body) throw new ToolFailure("`body` is empty.");
        const state = input.state;
        if (state !== "done" && state !== "question" && state !== "progress") throw new ToolFailure("`state` must be done, question or progress.");
        const s = input.screenshot as { path?: unknown; selector?: unknown } | undefined;
        const shot = s && typeof s.path === "string" && s.path.startsWith("/") ? { path: s.path, ...(typeof s.selector === "string" ? { selector: s.selector } : {}) } : undefined;
        await reply(body, state, shot, input.resolve === true, replyOptions(input.options));
        return state === "progress" ? "Posted. Keep going." : `Posted${state === "done" && input.resolve === true ? " and resolved" : ""}. The request is finished.`;
      }
    }
    throw new ToolFailure(`There is no tool “${name}”.`);
  };

  const model = agent.model ?? writer().model;
  const maxTurns = deps.maxTurns ?? 40;
  const maxTokens = deps.maxTokens ?? 3_000_000;
  const spent = () => usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
  // The same call, made again and again with nothing between: told so at the third, and the run ends at the fifth.
  let lastCall = "";
  let repeats = 0;
  let stuck = false;
  const repeated = (use: Anthropic.ToolUseBlock): string | null => {
    const call = `${use.name} ${JSON.stringify(use.input ?? {})}`;
    repeats = call === lastCall ? repeats + 1 : 1;
    lastCall = call;
    if (repeats >= 5) stuck = true;
    return repeats >= 3 ? `You have made this exact call ${repeats} times in a row, and it answers the same each time, so it wasn't made again. Do something different, or reply with state question and say what is in the way.` : null;
  };
  const stopped = (): Promise<ThreadAgent["stopped"] | null> => (conv ? Promise.resolve(null) : svc.thread(scope, number).then((t) => (t.agent?.id === agent.id && t.agent.state === "working" ? (t.agent.stopped ?? null) : null), () => null));
  const OUT_OF = "the commits so far are on the draft. Mention me again and I’ll carry on from them, or ask someone to take it from here.";
  try {
    for (let turn = 0; turn < maxTurns && ended === null; turn++) {
      if (spent() > maxTokens) {
        endAs = "budget";
        break;
      }
      const at = Date.now();
      // Read while the model thinks, so asking costs the run no time: has someone stopped it?
      const stopAsked = stopped();
      const res = await deps.model({ model, system, messages, tools: [...TOOLS, ...(conv ? [USE_RELEASE] : []), ...(manages ? SETTINGS_TOOLS : [])], effort: "medium" });
      turns++;
      const u = (res.usage ?? {}) as { input_tokens?: number | null; output_tokens?: number | null; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
      usage.input += u.input_tokens ?? 0;
      usage.cacheRead += u.cache_read_input_tokens ?? 0;
      usage.cacheWrite += u.cache_creation_input_tokens ?? 0;
      usage.output += u.output_tokens ?? 0;
      steps.push({ step: "model", ms: Date.now() - at, ...(typeof res.usage?.output_tokens === "number" ? { tokens: res.usage.output_tokens } : {}) });
      // Nothing it says is acted on until the run's claim is written.
      await confirmed();
      // Stopped: nothing more is done, and the reply says where things stand.
      // Before it writes, asked once more: a stop is never followed by another commit.
      const stop = (await stopAsked) ?? (res.content.some((b) => b.type === "tool_use" && WRITES.has(b.name)) ? await stopped() : null);
      if (stop) {
        endAs = "stopped";
        // Said as it is, whatever the page shows.
        warnedSame = true;
        await reply(writes > 0 ? `Stopped, as @${stop.by} asked. What I’d changed so far is on the draft.` : `Stopped, as @${stop.by} asked, before I changed anything.`, "done");
        break;
      }
      // The whole content goes back, thinking blocks included.
      messages.push({ role: "assistant", content: res.content });
      if (res.stop_reason === "refusal") {
        endAs = "refusal";
        await reply(`I can’t help with this request. Someone on the team will need to take it.`, "question");
        break;
      }
      const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      if (uses.length === 0) {
        if (res.stop_reason === "max_tokens") {
          messages.push({ role: "user", content: "Continue." });
          continue;
        }
        // Finished without replying: the last words are the reply.
        const text = res.content
          .filter((b): b is Anthropic.TextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        await reply(text || "I stopped without finishing. Could you say more about what you need?", "question");
        break;
      }
      const call = async (use: Anthropic.ToolUseBlock, again: string | null): Promise<Anthropic.ToolResultBlockParam> => {
        if (again) return { type: "tool_result", tool_use_id: use.id, content: again, is_error: true };
        try {
          return { type: "tool_result", tool_use_id: use.id, content: await timed(use.name, () => run(use.name, (use.input ?? {}) as Record<string, unknown>)) };
        } catch (error) {
          const message = error instanceof ToolFailure ? error.message : `That failed: ${error instanceof Error ? error.message : String(error)}`;
          return { type: "tool_result", tool_use_id: use.id, content: message, is_error: true };
        }
      };
      const asked = uses.map((use) => ({ use, again: repeated(use) }));
      // Reads asked for together run side by side; anything that writes, or looks at the page, takes its turn.
      const results: Anthropic.ToolResultBlockParam[] = [];
      if (asked.length > 1 && asked.every(({ use }) => READS.has(use.name))) results.push(...(await Promise.all(asked.map(({ use, again }) => call(use, again)))));
      else for (const { use, again } of asked) results.push(await call(use, again));
      messages.push({ role: "user", content: results });
      if (stuck && ended === null) {
        endAs = "loop";
        await reply(`I got stuck repeating one step and stopped. Here’s where it stands: ${OUT_OF}`, "question");
        break;
      }
    }
    if (ended === null) {
      endAs ??= "turns";
      await reply(`${endAs === "budget" ? "This took more reading and writing than one request may use, so I stopped" : "I ran out of steps before finishing this"}. Here’s where it stands: ${OUT_OF}`, "question");
    }
  } catch (error) {
    // A turn that failed before the claim was written: the claim decides whose request it is.
    const lost = error instanceof LostClaim ? error : await confirmed().then(() => null, (e: LostClaim) => e);
    if (lost) {
      if (lost.reason instanceof StoreChangedError) return attempt < 3 && threadId ? work(deps, agent, { threadId, ...(pickup ? { pickup } : {}), attempt: attempt + 1 }) : null;
      throw lost.reason;
    }
    // The writer's SDK isn't installed: the reply and the log are the one sentence that says what to run.
    if (error instanceof WriterUnavailable) {
      console.error(`[outboard] ${agent.name} on ${label}: ${error.message}`);
      await reply(error.message, "question").catch(() => undefined);
      return ended;
    }
    console.error(`[outboard] ${agent.name} on ${label}:`, error);
    if (error instanceof Error && TOO_LONG.test(error.message)) {
      endAs = "context";
      await reply(`This request grew longer than I can read in one go, so I stopped. Here’s where it stands: ${OUT_OF}`, "question").catch(() => undefined);
      return ended;
    }
    endAs = "error";
    await reply(`I couldn’t finish this: ${error instanceof Error ? error.message.split("\n")[0] : "something went wrong"}. Mention me again to retry.`, "question").catch(() => undefined);
  }
  return ended;
}

/** The after picture of a quick change: the thread's page as it is
 *  now, framed as the comment saw it, added to the agent's reply in a
 *  commit of its own, as a full run adds its own once the reply is read.
 *  Content shows before its build where the page can swap it in;
 *  else the picture waits for the draft's build. Never throws. */
export async function pictureAfter(deps: AgentDeps, agent: AgentConfig, threadId: string, commentId: string): Promise<void> {
  const parsed = parseThreadId(threadId);
  if (!parsed) return;
  const { scope, number } = parsed;
  const svc = deps.service;
  try {
    const began = Date.now();
    const started = await svc.thread(scope, number);
    if (isChat(started) || started.request || !started.comments.some((c) => c.id === commentId && c.author === agent.id)) return;
    const branch = await svc.workBranch(scope);
    const { viewport, scroll, colorScheme } = started.meta;
    const frame: Omit<CaptureRequest, "url"> = { ...(viewport ? { width: viewport.width, height: viewport.height } : {}), ...(scroll ? { scroll } : {}), ...(colorScheme === "dark" || colorScheme === "light" ? { colorScheme } : {}) };
    const shoot = (origin: string, script?: string) => deps.capturer.capture({ url: new URL(started.page.path, `${origin}/`).href, ...frame, ...(script ? { script } : {}) });
    let png: Uint8Array | null = null;
    if (deps.pages && deps.corpus) {
      const source = await deps.pages(branch, false);
      const from = source.note ? await servedCommit(deps.fetch, source.origin, deps.basePath) : null;
      const changes = from ? await liveChanges(svc.store, deps.corpus, branch, from).catch(() => null) : null;
      if (!source.note) png = await shoot(source.origin);
      else if (changes && !changes.code && changes.entries.length > 0 && !changes.entries.some((e) => e.build || !e.before || !e.after)) {
        // Not all of it shows word for word: wait for the build.
        png = await shoot(source.origin, liveScript(`${source.origin}${deps.basePath}/live.js`, changes.entries)).catch((error) => (error instanceof CaptureIncomplete ? null : Promise.reject(error)));
      }
    }
    png ??= await shoot(deps.pages ? (await deps.pages(branch)).origin : deps.siteOrigin);
    if (png.length === 0) return;
    const bytes = png;
    const name = `${number}.${commentId}.${imageType(bytes) === "image/png" ? "png" : "webp"}`;
    await svc.withScope(scope, async () => {
      const t = await svc.thread(scope, number);
      const reply = t.comments.find((c) => c.id === commentId);
      if (!reply || reply.attachments?.includes(name)) return;
      const timing = t.agent?.id === agent.id && t.agent.timing ? { ...t.agent.timing, steps: [...t.agent.timing.steps, { step: "after picture", ms: Date.now() - began }] } : undefined;
      await svc.writeThread({ ...t, comments: t.comments.map((c) => (c.id === commentId ? { ...c, attachments: [...(c.attachments ?? []), name] } : c)), ...(t.agent && timing ? { agent: { ...t.agent, timing } } : {}) }, [{ name, bytes }], commitMessages.picture(number), agentAuthor(agent));
    });
  } catch (error) {
    console.error(`[outboard] ${agent.name}’s picture for ${threadId}:`, error instanceof Error ? error.message.split("\n")[0] : error);
  }
}

/** Runs built-in agents in the background, side by side: one run at a
 *  time per thread, and per element. */
export class AgentRunner {
  private running = new Map<string, Promise<unknown>>();

  /** `dispatch`: where a run goes instead of this process — a queue whose
   *  consumer calls `run` (a host that stops a request's work soon after it
   *  answers). */
  constructor(
    private readonly deps: () => Promise<AgentDeps | null>,
    private readonly dispatch?: (job: { thread: string }) => Promise<unknown>,
  ) {}

  /** Work a thread whose agent is built in — here, or by dispatching it —
   *  unless it is already being worked. */
  kick(thread: Pick<Thread, "id" | "agent">, agents: AgentConfig[]): Promise<unknown> | null {
    if (!this.dispatch) return this.run(thread, agents);
    if (!builtinFor(thread, agents) || this.running.has(thread.id)) return null;
    const p = this.dispatch({ thread: thread.id })
      .catch((error) => console.error(`[outboard] couldn’t hand ${thread.id} to the agent:`, error))
      .finally(() => this.running.delete(thread.id));
    this.running.set(thread.id, p);
    return p;
  }

  /** Work a thread here, now: what `kick` does without a dispatcher, and what a queue's consumer calls. */
  run(thread: Pick<Thread, "id" | "agent">, agents: AgentConfig[], pickup?: RunPickup): Promise<unknown> | null {
    const agent = builtinFor(thread, agents);
    if (!agent || this.running.has(thread.id)) return null;
    const p: Promise<unknown> = (async () => {
      const deps = await this.deps();
      if (!deps) return null;
      const ended = await runAgent(deps, agent, thread.id, pickup);
      const at = ended === null ? null : parseThreadId(thread.id);
      if (!at) return ended;
      const [now, others] = await Promise.all([deps.service.thread(at.scope, at.number).catch(() => null), deps.service.threads(at.scope).then((r) => r.threads, () => [] as Thread[])]);
      // Requests on the same element waited for this one: they start now, beside each other's.
      const next = now ? others.filter((o) => o.number !== at.number && !o.resolved && o.agent?.state === "queued" && sameElement(o, now)) : [];
      // A request made while this one ran left the thread queued: work it next.
      this.running.delete(thread.id);
      await Promise.all([...(now?.agent?.state === "queued" && !now.resolved ? [now] : []), ...next].map((t) => this.kick(t, agents)));
      return ended;
    })()
      .catch((error) => console.error(`[outboard] agent on ${thread.id}:`, error))
      .finally(() => {
        if (this.running.get(thread.id) === p) this.running.delete(thread.id);
      });
    this.running.set(thread.id, p);
    return p;
  }

  /** Pick up whatever is waiting: queued requests, and work a stopped server left half done. */
  async sweep(service: OutboardService): Promise<Promise<unknown>[]> {
    const { config } = await service.settings();
    if (!config.agents.some((a) => runtimeOf(a) === "builtin")) return [];
    const started: Promise<unknown>[] = [];
    const stale = Date.now() - STALE_RUN_MS;
    for (const scope of await service.scopes()) {
      for (const t of (await service.threads(scope)).threads) {
        if (!t.agent || t.resolved) continue;
        const stuck = t.agent.state === "working" && Date.parse(t.agent.updatedAt) < stale;
        const p = this.kick(stuck ? { ...t, agent: { ...t.agent, state: "queued" } } : t, config.agents);
        if (p) started.push(p);
      }
    }
    return started;
  }
}

/** The built-in agent a thread is queued for, if any. */
function builtinFor(thread: Pick<Thread, "agent">, agents: AgentConfig[]): AgentConfig | null {
  const agent = thread.agent ? agents.find((a) => a.id === thread.agent!.id) : undefined;
  return agent && thread.agent!.state === "queued" && runtimeOf(agent) === "builtin" ? agent : null;
}
