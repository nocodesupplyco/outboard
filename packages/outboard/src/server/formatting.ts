// The content check (docs/content-formatting.md): what Outboard
// notices about how a site's Markdown entries are written, and says in the
// inbox — never a rule a publish has to pass. Five findings, each only what
// is certain from the file itself: a body kept as HTML, pictures with no
// description, markup another editor left behind, blocks the content editor
// keeps as written, and HTML that doesn't close. Pure: the same findings
// reach the inbox as review items, `outboard doctor` as lines, and an agent
// over MCP as words. It reads a body with the editor's own reader, so "kept
// as written" here is exactly what the editor shows as a card.

import { parseMarkdown, serializeMarkdown } from "../overlay/editor/markdown.js";
import { createReview, labelOf } from "./review.js";
import { setResolved } from "./threads.js";
import type { ReviewItem, Thread } from "./types.js";

export type FormattingKind = "html-body" | "alt" | "leftover" | "as-written" | "unbalanced";
export const FORMATTING_KINDS: readonly FormattingKind[] = ["unbalanced", "alt", "leftover", "html-body", "as-written"];

/** The review items' type, and each one's key by its kind. */
export const FORMATTING_TYPE = "content.check";
export const formattingKey = (kind: FormattingKind) => `content-check:${kind}`;
/** The guideline every item links: one heading a finding. */
export const FORMATTING_GUIDE = "https://github.com/nocodesupplyco/outboard/blob/main/docs/content-formatting.md";

/** One Markdown entry to check. */
export interface FormattingEntry {
  id: string;
  title: string;
  /** Its collection's label: "Projects". */
  group: string;
  /** Repo-relative. */
  file: string;
  body: string;
  /** The page that shows it. */
  path?: string;
}

export interface FormattingHit {
  id: string;
  title: string;
  group: string;
  file: string;
  path?: string;
  /** How many: pictures, tags, blocks. One for a finding about the whole body. */
  count: number;
  /** What was found, as written, for the item to quote. */
  sample?: string;
}

export interface FormattingFinding {
  kind: FormattingKind;
  /** Entries A to Z by file. */
  entries: FormattingHit[];
  /** The sum of the entries' counts. */
  count: number;
  /** leftover: whose markup it is, when it is one tool's. */
  from?: string;
  /** html-body: one line of a body as it is, and as Markdown. */
  example?: { before: string; after: string };
}

// ---------------------------------------------------------------- reading a body

/** Code is words about markup, never markup: fenced blocks, inline code and comments blanked, offsets kept. */
function withoutCode(body: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return body
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm, blank)
    .replace(/(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, blank)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, blank);
}

const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+(?:"[^"]*"|'[^']*'|[^'">])*)?)>/g;
const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
/** Elements HTML closes by itself, so one left open is no mistake. */
const IMPLIED = new Set("p li td th tr dt dd option thead tbody tfoot colgroup".split(" "));
/** The elements a body's HTML is made of. A name outside it (`Array<string>` in prose, a component) is never judged. */
const KNOWN = new Set(
  "a abbr address article aside audio b blockquote button caption cite code dd del details dfn div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header i iframe ins kbd label legend li main mark nav ol p picture pre q s section small span strong sub summary sup table tbody td tfoot th thead time tr u ul video".split(
    " ",
  ),
);

/** The first tag that doesn't pair up, as written; null when every one does. */
export function unbalancedTag(body: string): string | null {
  const text = withoutCode(body).replace(/<!--[\s\S]*?-->/g, "");
  const open: string[] = [];
  for (const m of text.matchAll(TAG)) {
    const name = m[2]!.toLowerCase();
    if (!KNOWN.has(name) || VOID.has(name) || m[3]!.trimEnd().endsWith("/")) continue;
    if (m[1] === "") {
      open.push(name);
      continue;
    }
    const at = open.lastIndexOf(name);
    if (at === -1) return `</${name}>`;
    const left = open.slice(at + 1).find((n) => !IMPLIED.has(n));
    if (left) return `<${left}>`;
    open.length = at;
  }
  const left = open.find((n) => !IMPLIED.has(n));
  return left ? `<${left}>` : null;
}

const HAS_ALT = /\salt\s*=\s*(?:"[^"]*\S[^"]*"|'[^']*\S[^']*'|[^\s"'>]+)/i;
/** A picture marked as decoration needs no description. */
const DECORATION = /\s(?:role\s*=\s*["']?(?:presentation|none)\b|aria-hidden\s*=\s*["']?true\b)/i;

/** Pictures with nothing to say what they show: an `<img>` with no alt text, a Markdown image with empty brackets. */
export function picturesWithoutAlt(body: string): number {
  const text = withoutCode(body).replace(/<!--[\s\S]*?-->/g, "");
  let n = 0;
  for (const m of text.matchAll(/<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) if (!HAS_ALT.test(m[0]) && !DECORATION.test(m[0])) n++;
  for (const _ of text.matchAll(/!\[\s*\]\((?!\s*\))/g)) n++;
  return n;
}

const CLASS = (names: string) => new RegExp(`\\sclass\\s*=\\s*["'][^"']*(?<![\\w-])(?:${names})`, "i");
/** What each tool writes into the HTML it exports, and nothing reads afterwards. */
const LEFTOVERS: readonly { from: string; tag: RegExp }[] = [
  { from: "Webflow", tag: new RegExp(`\\sdata-rt-[\\w-]+|\\sdata-w-id\\s*=|${CLASS("w-[a-z][\\w-]*").source}`, "i") },
  { from: "WordPress", tag: CLASS("wp-block-|wp-image-|wp-caption|wp-embed") },
  { from: "Squarespace", tag: new RegExp(`\\sdata-sqsp[\\w-]*|${CLASS("sqs-").source}`, "i") },
  { from: "Word", tag: new RegExp(`\\sstyle\\s*=\\s*["'][^"']*mso-|${CLASS("Mso").source}`) },
  { from: "Google Docs", tag: /\sid\s*=\s*["']docs-internal-guid/i },
];

/** Tags that carry another editor's own classes and attributes, by the tool that wrote them. */
export function leftoverMarkup(body: string): { count: number; from: string[]; sample?: string } {
  const text = withoutCode(body);
  const from = new Set<string>();
  let count = 0;
  let sample: string | undefined;
  for (const m of text.matchAll(/<[a-zA-Z](?:"[^"]*"|'[^']*'|[^'">])*>/g)) {
    const hit = LEFTOVERS.find((l) => l.tag.test(m[0]));
    if (!hit) continue;
    count++;
    from.add(hit.from);
    sample ??= m[0];
  }
  // WordPress's block editor also frames each block in a comment.
  const frames = [...text.matchAll(/<!--\s*\/?wp:[\s\S]*?-->/g)];
  if (frames.length) {
    count += frames.length;
    from.add("WordPress");
    sample ??= frames[0]![0];
  }
  return { count, from: [...from], ...(sample ? { sample } : {}) };
}

/** What the editor keeps as written by design (a table, a picture, an embed, a site's own block) is no finding. */
const BY_DESIGN = new Set(["Table", "Image", "Embed", "Pages", "Block"]);
const MDX = /\.mdx$/i;
const short = (s: string, max = 160) => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** One entry's findings: for each kind found, how many and a sample. */
export function checkEntry(entry: Pick<FormattingEntry, "file" | "body">): Partial<Record<FormattingKind, { count: number; sample?: string; from?: string[]; example?: { before: string; after: string } }>> {
  const out: ReturnType<typeof checkEntry> = {};
  if (entry.body.trim() === "") return out;
  const alt = picturesWithoutAlt(entry.body);
  if (alt) out.alt = { count: alt };
  const left = leftoverMarkup(entry.body);
  if (left.count) out.leftover = { count: left.count, from: left.from, ...(left.sample ? { sample: short(left.sample) } : {}) };
  // MDX is JSX: its elements are the site's components, and its build already refuses one left open.
  if (MDX.test(entry.file)) return out;
  const stray = unbalancedTag(entry.body);
  if (stray) out.unbalanced = { count: 1, sample: stray };
  const parsed = parseMarkdown(entry.body);
  if (parsed.source.html) {
    // The first heading or paragraph, as it is and as the editor would write it in Markdown.
    const shown = parsed.blocks.find((b) => b.type === "h" && b.origin) ?? parsed.blocks.find((b) => b.type === "p" && b.origin);
    const unit = shown?.origin ? parsed.source.units[shown.origin.unit] : undefined;
    const before = unit ? short(parsed.source.text.slice(unit.from, unit.to), 200) : "";
    const after = shown ? short(serializeMarkdown([{ ...shown, origin: undefined } as typeof shown]), 200) : "";
    out["html-body"] = { count: 1, ...(before && after && before !== after ? { example: { before, after } } : {}) };
  }
  const kept = parsed.blocks.filter((b) => b.type === "raw" && !BY_DESIGN.has(b.label ?? ""));
  // HTML that doesn't close reads as one raw block: that is the finding above, not a second one.
  if (kept.length && !stray) out["as-written"] = { count: kept.length, sample: short(kept[0]!.text ?? "") };
  return out;
}

/** Every finding across the entries, in the order the inbox lists them: what's broken first, what's optional last. */
export function checkFormatting(entries: readonly FormattingEntry[]): FormattingFinding[] {
  const found = new Map<FormattingKind, FormattingFinding>();
  const tools = new Set<string>();
  for (const e of [...entries].sort((a, b) => a.file.localeCompare(b.file))) {
    const got = checkEntry(e);
    for (const kind of FORMATTING_KINDS) {
      const hit = got[kind];
      if (!hit) continue;
      const f = found.get(kind) ?? { kind, entries: [], count: 0 };
      f.entries.push({ id: e.id, title: e.title, group: e.group, file: e.file, ...(e.path ? { path: e.path } : {}), count: hit.count, ...(hit.sample ? { sample: hit.sample } : {}) });
      f.count += hit.count;
      if (hit.example && !f.example) f.example = hit.example;
      for (const t of hit.from ?? []) tools.add(t);
      found.set(kind, f);
    }
  }
  const leftover = found.get("leftover");
  if (leftover && tools.size === 1) leftover.from = [...tools][0]!;
  return FORMATTING_KINDS.flatMap((k) => (found.has(k) ? [found.get(k)!] : []));
}

// ---------------------------------------------------------------- saying it

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
const entriesOf = (n: number) => plural(n, "entry", "entries");
const and = (names: string[]) => (names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** A finding's entries by their collection, largest first: "Projects · 14 entries". */
function byGroup(f: FormattingFinding): { group: string; entries: number; count: number }[] {
  const groups = new Map<string, { group: string; entries: number; count: number }>();
  for (const e of f.entries) {
    const g = groups.get(e.group) ?? { group: e.group, entries: 0, count: 0 };
    g.entries++;
    g.count += e.count;
    groups.set(e.group, g);
  }
  return [...groups.values()].sort((a, b) => b.entries - a.entries || a.group.localeCompare(b.group));
}

interface Words {
  title: string;
  summary: string;
  /** What each entry's count is of. */
  unit: (n: number) => string;
  optional: boolean;
  /** What "Fix with …" asks the agent. */
  ask: string;
  /** What Dismiss says when leaving it is as right as fixing it. */
  keep?: string;
  after: string;
  anchor: string;
}

function wordsOf(f: FormattingFinding): Words {
  const groups = and(byGroup(f).map((g) => g.group));
  const n = f.entries.length;
  const these = n === 1 ? "this entry" : "these entries";
  switch (f.kind) {
    case "html-body":
      return {
        title: n === 1 ? "1 entry keeps its words as HTML" : `${entriesOf(n)} keep their words as HTML`,
        summary: `${n === 1 ? `An entry in ${groups} stores its body` : `${groups} ${byGroup(f).length === 1 ? "stores" : "store"} each body`} as HTML inside a Markdown file. Outboard edits ${n === 1 ? "it as it is" : "them as they are"}. Markdown is easier for people and agents to read and change.`,
        unit: () => "",
        optional: true,
        ask: `Convert the body of ${these} from HTML to Markdown, keeping every word, link and picture, and leaving the frontmatter as it is. Keep as HTML only what Markdown can't say (an embed, a figure with a caption, a table).`,
        keep: "Keep as HTML",
        after: "The pages read the same afterwards.",
        anchor: "html-in-a-markdown-file",
      };
    case "alt":
      return {
        title: f.count === 1 ? "1 picture has no description" : `${plural(f.count, "picture")} have no description`,
        summary: `${plural(f.count, "picture")} in ${entriesOf(n)} (${groups}) ${f.count === 1 ? "has" : "have"} no alt text, so screen readers and search engines can't tell what ${f.count === 1 ? "it shows" : "they show"}.`,
        unit: (c) => plural(c, "picture"),
        optional: false,
        ask: `Write alt text for every picture in ${these} that has none: look at each picture and the words around it, and say what it shows in one plain sentence. A picture that is only decoration gets role="presentation" instead.`,
        after: "Nothing changes for people looking at the page.",
        anchor: "pictures-with-no-description",
      };
    case "leftover":
      return {
        title: `${n === 1 ? "1 entry carries" : `${entriesOf(n)} carry`} markup left over from ${f.from ?? "another editor"}`,
        summary: `Classes and attributes from ${f.from ? `${f.from}'s editor` : "the editor the content came from"} are still in ${groups}. They do nothing here, and they make the files harder to read and change.`,
        unit: (c) => plural(c, "tag"),
        optional: false,
        ask: `Take out the classes and attributes ${f.from ?? "another editor"} left in ${these} (data-rt-*, data-w-id, w-* classes and the like), and any wrapper element that was only there to carry them. Change no words, links or pictures. Before removing a class, check the site's styles don't use it; leave the ones they do.`,
        after: "The pages look the same afterwards.",
        anchor: "leftover-markup",
      };
    case "as-written":
      return {
        title: f.count === 1 ? "1 block opens as source in the editor" : `${plural(f.count, "block")} open as source in the editor`,
        summary: `The content editor shows ${f.count === 1 ? "this block" : "these blocks"} in ${groups} as written rather than as formatted text: HTML with its own structure, a quote or a list holding other blocks. People can't edit ${f.count === 1 ? "it" : "them"} in place.`,
        unit: (c) => plural(c, "block"),
        optional: true,
        ask: `In ${these}, rewrite the blocks the content editor keeps as written (HTML with its own structure, a quote or a list holding other blocks) as plain Markdown, wherever that keeps every word and the page reads the same. Leave a block alone when rewriting it would change how the page looks, and say which you left.`,
        keep: "Leave as written",
        after: "What can't be said in plain Markdown stays as it is.",
        anchor: "blocks-kept-as-written",
      };
    case "unbalanced":
      return {
        title: n === 1 ? "1 entry has HTML that doesn't close" : `${entriesOf(n)} have HTML that doesn't close`,
        summary: `A tag in ${groups} is opened and never closed, or closed and never opened. Browsers guess what was meant, so the rest of the page can end up inside it.`,
        unit: () => "",
        optional: false,
        ask: `Fix the HTML that doesn't pair up in ${these}: close what is left open and take out a closing tag with no opener, so the entry reads as it was meant to. Change no words.`,
        after: "",
        anchor: "html-that-doesnt-close",
      };
  }
}

const LISTED = 8;
const ASKED = 40;

/** A finding as the inbox shows it: its words, what it counts, an example, and what to do. `agent` is who "Fix with …" asks. */
export function formattingReview(f: FormattingFinding, agent: { id: string; name: string }): { review: ReviewItem; summary: string } {
  const w = wordsOf(f);
  const groups = byGroup(f);
  const blocks: ReviewItem["blocks"] = [];
  blocks.push({
    kind: "facts",
    items: [...groups.slice(0, 6).map((g) => ({ label: g.group, value: w.unit(g.count) && g.count !== g.entries ? `${w.unit(g.count)} in ${entriesOf(g.entries)}` : entriesOf(g.entries) })), { label: "Needs fixing", value: w.optional ? "No, optional" : f.kind === "unbalanced" ? "Yes" : "Worth doing" }],
  });
  if (f.kind === "html-body" && f.example) blocks.push({ kind: "diff", label: "What changes in a file", show: "sides", before: f.example.before, after: f.example.after });
  else {
    const most = [...f.entries].sort((a, b) => b.count - a.count || a.file.localeCompare(b.file)).slice(0, LISTED);
    blocks.push({ kind: "list", items: [...most.map((e) => `${e.title}${w.unit(e.count) ? ` · ${w.unit(e.count)}` : e.sample ? ` · \`${e.sample}\`` : ""}`), ...(f.entries.length > LISTED ? [`and ${plural(f.entries.length - LISTED, "more entry", "more entries")}`] : [])] });
    const sample = f.kind === "leftover" || f.kind === "as-written" ? f.entries.find((e) => e.sample)?.sample : undefined;
    if (sample) blocks.push({ kind: "quote", text: sample, cite: f.entries.find((e) => e.sample)!.title });
  }
  if (w.after) blocks.push({ kind: "text", text: w.after });
  const files = f.entries.slice(0, ASKED).map((e) => e.file);
  const ask = `${w.ask}\n\n${files.join("\n")}${f.entries.length > ASKED ? `\n…and ${f.entries.length - ASKED} more in the same folders, written the same way.` : ""}\n\nThe guideline: ${FORMATTING_GUIDE}#${w.anchor}`;
  const one = f.entries.length === 1 ? f.entries[0]!.path : undefined;
  const review: ReviewItem = {
    type: FORMATTING_TYPE,
    title: w.title,
    key: formattingKey(f.kind),
    blocks,
    actions: [
      { kind: "agent", label: `Fix with ${agent.name}`.slice(0, 40), ask: ask.slice(0, 8000), agent: agent.id },
      { kind: "link", label: "Read the guideline", href: `${FORMATTING_GUIDE}#${w.anchor}` },
      ...(one ? [{ kind: "page" as const, path: one }] : []),
      { kind: "dismiss", ...(w.keep ? { label: w.keep } : {}) },
    ],
    data: { kind: f.kind, count: f.count, entries: f.entries.slice(0, 150).map((e) => ({ id: e.id, file: e.file, count: e.count })) },
  };
  return { review, summary: w.summary };
}

/** The findings in plain lines, for `outboard doctor` and an agent's `check_formatting`. */
export function formattingWords(findings: readonly FormattingFinding[], opts: { files?: number } = {}): string {
  if (findings.length === 0) return "Content formatting: nothing to report.";
  const max = opts.files ?? 200;
  return findings
    .map((f) => {
      const w = wordsOf(f);
      const lines = f.entries.slice(0, max).map((e) => `  ${e.file}${w.unit(e.count) ? ` (${w.unit(e.count)})` : e.sample ? ` (${e.sample})` : ""}`);
      if (f.entries.length > max) lines.push(`  …and ${f.entries.length - max} more`);
      return `${w.title}${w.optional ? " (optional)" : ""}\n${w.summary}\n${lines.join("\n")}\n  ${FORMATTING_GUIDE}#${w.anchor}`;
    })
    .join("\n\n");
}

// ---------------------------------------------------------------- the inbox

/** What a check changes among a scope's threads: one item a kind, by its key.
 *  An open item is updated in place, or resolved once its finding is gone; an
 *  item someone dismissed (or resolved by hand) stays as they left it, for
 *  good; one an agent was asked to fix is left alone while the agent works,
 *  and what is still there afterwards is a new item. Nothing to write when
 *  nothing changed, so a check that finds the same things commits nothing. */
export function reconcileFormatting(threads: readonly Thread[], findings: readonly FormattingFinding[], input: { scope: string; next: number; agent: { id: string; name: string }; at: string }): Thread[] {
  const out: Thread[] = [];
  let n = input.next;
  for (const kind of FORMATTING_KINDS) {
    const key = formattingKey(kind);
    const latest = threads.filter((t) => t.review?.type === FORMATTING_TYPE && t.review.key === key).sort((a, b) => b.number - a.number)[0];
    const finding = findings.find((f) => f.kind === kind);
    const decided = latest?.review?.decided ?? null;
    // Resolved by the check itself (its finding had gone) is no one's decision.
    const dismissed = !!latest && (decided ? latest.review!.actions.some((a) => a.kind === "dismiss" && labelOf(a) === decided.label) : latest.resolved !== null && latest.resolved.by !== input.agent.id);
    const busy = !!latest?.agent && latest.agent.state !== "done";
    if (!finding) {
      if (latest && !latest.resolved && !dismissed && !busy) out.push(setResolved(latest, true, input.agent.id, input.at));
      continue;
    }
    if (dismissed || busy) continue;
    const { review, summary } = formattingReview(finding, input.agent);
    if (latest && !decided && !latest.resolved) {
      const [first, ...rest] = latest.comments;
      if (JSON.stringify(latest.review) === JSON.stringify(review) && first?.body === summary) continue;
      out.push({ ...latest, review, comments: [{ ...first!, body: summary }, ...rest] });
      continue;
    }
    out.push(createReview({ scope: input.scope, number: n++, review, summary, author: input.agent.id, at: input.at }));
  }
  return out;
}
