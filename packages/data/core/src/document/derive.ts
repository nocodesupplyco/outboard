import { GFM, parser as markdownParser } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import type { ActionBlock, AttrValue, Binding, Block, ContentDoc, InlineMark, InlineRun, ItemBlock, ListEntry, PageMeta } from "@nocodesupplyco/outboard-schema";
import { BindingSchema, cellValue, itemsFromTable } from "@nocodesupplyco/outboard-schema";
import { parseAttrsLine, parseCtaLine } from "./syntax.js";

/**
 * Markdown → ContentDoc: the derive half of the derive → reconcile → carry
 * loop.
 * This is the INVERSE of serialize.ts — every convention that file records
 * is read back here, and the two are tested as a round trip over the
 * fixture corpus. Where Markdown cannot express something the corpus holds
 * (roles, claim bindings, media intent) the block is derived plainly and
 * the annotation is carried back from the stored page AFTER ids are
 * reconciled (carry.ts). Nothing is dropped silently: every convention
 * either round-trips, or produces a warning naming what changed.
 *
 * The structural contract (plus the choices serialize.ts makes):
 *
 * 1. The body starts at the first `##`. A `##` heading opens a top-level
 *    section that runs until the next heading of level ≤ 2, or a rule.
 *    An `#` in the body is an over-promoted section heading: it derives
 *    as `##` with a warning.
 * 2. Under any heading, sibling sub-headings at the SAME level form a run.
 *    A run of two or more derives a GROUP of ITEMS (one item per heading);
 *    a run of one derives a nested SECTION. Runs are broken by a heading at
 *    a different level, by any content chunk between them, and by a rule.
 * 3. A thematic break (`---`) closes the innermost open heading container:
 *    inside an item it returns to the item's section (or the page); inside
 *    a section it returns to the page. It is how content after a group
 *    lands in the group's section instead of in its last item, and how a
 *    group or a lone block lives at the top level after a section. The
 *    serializer emits it exactly where derive needs it (serialize.ts
 *    convention 13); an author may also type it.
 * 4. A heading run at the top level whose level is deeper than 2 is a
 *    group (≥2) or a section (1) — with a note for the skipped level.
 * 5. Leaves map by type: paragraph → text; list → list, nesting kept as
 *    entries with `items`; blockquote → quote when its last line is
 *    an `— Name, Role, Org` attribution, else a `text` with role
 *    "pull-quote" (a quote requires attribution); image-only
 *    paragraph → media; `→ [Label](target) {intent}` → action; fenced
 *    `embed <component>` → embed; fenced `pages` → a bound group, its items
 *    from `options.bound` (convention 14); pipe table → items with
 *    attributes; any other fenced or indented code → a code block.
 * 6. Directly under a section heading, an italic-only paragraph is the
 *    section's SUBTITLE. Directly under an item heading, a
 *    `key: value · key: value` paragraph is the item's ATTRS: values that
 *    parse as numbers or booleans are typed, everything else is a string.
 *    Both are reported as info-level notes so the author can see what
 *    the convention consumed (silent loss is the hazard).
 * 7. Inline: `*em*`, `**strong**`, `[text](target)` → runs with marks in
 *    canonical order; adjacent same-shape runs merge; backslash
 *    escapes resolve. Inline code and strikethrough have no run mark: the
 *    text is kept plain, with a warning.
 *
 * Ids are minted from heading slugs (`b.<slug>`) and, for leaves, from the
 * enclosing heading plus type and position. They are placeholders: the
 * reconciler replaces them with the stored ids of record wherever it can,
 * and mints keep these names.
 */

const parser = markdownParser.configure(GFM);

export type DeriveSeverity = "warning" | "info";

export interface DeriveNote {
  severity: DeriveSeverity;
  code: string;
  message: string;
  /** Source range in the body, when the note anchors to one. */
  from?: number;
  to?: number;
  /** The (fresh) block id the note concerns, when one exists. */
  blockId?: string;
}

export interface DerivedContent {
  blocks: Block[];
  notes: DeriveNote[];
}

export interface DerivedDocument extends DerivedContent {
  doc: ContentDoc;
}

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

const MAX_SLUG_WORDS = 5;

export function slugify(text: string): string {
  const words = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .split(/[\s-]+/)
    .filter((w) => w !== "")
    .slice(0, MAX_SLUG_WORDS)
    .map((w) => w.replace(/[^a-z0-9]/g, ""))
    .filter((w) => w !== "");
  return words.join("-");
}

class IdMinter {
  private readonly used = new Set<string>();

  mint(base: string): string {
    const seg = base === "" ? "block" : base;
    let id = `b.${seg}`;
    let n = 2;
    while (this.used.has(id)) id = `b.${seg}-${n++}`;
    this.used.add(id);
    return id;
  }
}

// ---------------------------------------------------------------------------
// Inline runs
// ---------------------------------------------------------------------------

const MARK_ORDER: InlineMark[] = ["em", "strong", "link"];

interface RunCtx {
  src: string;
  notes: DeriveNote[];
  /** Set once per block so a paragraph full of `code` warns once. */
  warned: Set<string>;
}

function warnOnce(ctx: RunCtx, code: string, message: string, from: number, to: number): void {
  if (ctx.warned.has(code)) return;
  ctx.warned.add(code);
  ctx.notes.push({ severity: "warning", code, message, from, to });
}

function pushRun(
  out: InlineRun[],
  text: string,
  marks: ReadonlySet<InlineMark>,
  target: string | undefined,
): void {
  if (text === "") return;
  const run: InlineRun = { t: text };
  if (marks.size > 0) run.marks = MARK_ORDER.filter((m) => marks.has(m));
  if (marks.has("link") && target !== undefined) run.target = target;
  const last = out[out.length - 1];
  if (
    last &&
    sameMarks(last.marks, run.marks) &&
    last.target === run.target &&
    last.claimRef === undefined
  ) {
    last.t += run.t;
    return;
  }
  out.push(run);
}

function sameMarks(a: InlineMark[] | undefined, b: InlineMark[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((m, i) => m === y[i]);
}

/**
 * Collect inline runs from the children of `node` within [from, to).
 * Gaps between child nodes are plain text (escapes and marks are nodes).
 */
function collectRuns(
  ctx: RunCtx,
  node: SyntaxNode,
  from: number,
  to: number,
  marks: ReadonlySet<InlineMark>,
  target: string | undefined,
  out: InlineRun[],
): void {
  let pos = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.to <= from) continue;
    if (child.from >= to) break;
    if (child.from > pos) pushRun(out, ctx.src.slice(pos, child.from), marks, target);
    pos = Math.max(pos, child.from);
    switch (child.name) {
      case "Emphasis":
      case "StrongEmphasis": {
        const next = new Set(marks);
        next.add(child.name === "Emphasis" ? "em" : "strong");
        collectRuns(ctx, child, child.from, child.to, next, target, out);
        break;
      }
      case "Link": {
        const url = child.getChild("URL");
        const linkTarget = url ? ctx.src.slice(url.from, url.to) : "";
        const markNodes = child.getChildren("LinkMark");
        const open = markNodes[0];
        const close = markNodes[1];
        const next = new Set(marks);
        next.add("link");
        if (open && close) {
          collectRuns(ctx, child, open.to, close.from, next, linkTarget, out);
        } else {
          pushRun(out, ctx.src.slice(child.from, child.to), marks, target);
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(linkTarget) && !/^(page|route|intent)\./.test(linkTarget)) {
          warnOnce(
            ctx,
            "link/external-url",
            `link target "${linkTarget}" is a URL — the corpus expects a page/route/intent reference (page.*, route.*)`,
            child.from,
            child.to,
          );
        }
        break;
      }
      case "Autolink": {
        const text = ctx.src.slice(child.from, child.to).replace(/^<|>$/g, "");
        const next = new Set(marks);
        next.add("link");
        pushRun(out, text, next, text);
        break;
      }
      case "Image": {
        // Inline images inside prose have no run form: keep the alt text.
        const alt = imageParts(ctx.src, child).alt;
        pushRun(out, alt, marks, target);
        warnOnce(
          ctx,
          "media/inline-image",
          "an image inside a paragraph has no home in a text block — its alt text was kept as prose; put the image on its own line to derive a media block",
          child.from,
          child.to,
        );
        break;
      }
      case "InlineCode": {
        const codeMarks = child.getChildren("CodeMark");
        const open = codeMarks[0];
        const close = codeMarks[codeMarks.length - 1];
        const text =
          open && close && close !== open ? ctx.src.slice(open.to, close.from) : ctx.src.slice(child.from, child.to);
        pushRun(out, text, marks, target);
        warnOnce(
          ctx,
          "inline/code",
          "inline code has no run mark in the corpus — kept as plain text",
          child.from,
          child.to,
        );
        break;
      }
      case "Escape":
        pushRun(out, ctx.src.slice(child.from + 1, child.to), marks, target);
        break;
      case "HardBreak":
        pushRun(out, "\n", marks, target);
        break;
      case "QuoteMark":
        // `> ` continuation prefixes inside a blockquote paragraph.
        if (ctx.src[child.to] === " ") pos = child.to + 1;
        else pos = child.to;
        continue;
      case "Strikethrough":
        collectRuns(ctx, child, child.from, child.to, marks, target, out);
        warnOnce(
          ctx,
          "inline/strikethrough",
          "strikethrough has no run mark in the corpus — kept as plain text",
          child.from,
          child.to,
        );
        break;
      case "EmphasisMark":
      case "LinkMark":
      case "CodeMark":
      case "URL":
      case "LinkTitle":
      case "LinkLabel":
      case "StrikethroughMark":
        break;
      default:
        if (child.firstChild) collectRuns(ctx, child, child.from, child.to, marks, target, out);
        else pushRun(out, ctx.src.slice(child.from, child.to), marks, target);
    }
    pos = Math.max(pos, child.to);
  }
  if (pos < to) pushRun(out, ctx.src.slice(pos, to), marks, target);
}

function runsOf(ctx: RunCtx, node: SyntaxNode, from = node.from, to = node.to): InlineRun[] {
  const out: InlineRun[] = [];
  collectRuns(ctx, node, from, to, new Set(), undefined, out);
  return out;
}

function plainText(runs: InlineRun[]): string {
  return runs.map((r) => r.t).join("");
}

function imageParts(src: string, image: SyntaxNode): { alt: string; target: string } {
  const marks = image.getChildren("LinkMark");
  const url = image.getChild("URL");
  const open = marks[0];
  const close = marks[1];
  const alt = open && close ? unescapeInline(src.slice(open.to, close.from)) : "";
  return { alt, target: url ? src.slice(url.from, url.to) : "" };
}

function unescapeInline(text: string): string {
  return text.replace(/\\([\\`*_[\]|#>+-])/g, "$1");
}

// ---------------------------------------------------------------------------
// Outline: headings and rules shape the tree; everything else is a chunk.
// ---------------------------------------------------------------------------

interface Chunk {
  kind: "chunk";
  node: SyntaxNode;
  from: number;
  to: number;
}

/** Where a rule landed after popping: it ends the current heading run. */
interface Break {
  kind: "break";
}

interface HeadingNode {
  kind: "heading";
  level: number;
  title: string;
  from: number;
  /** End of the last thing inside this heading (updated as the body grows). */
  to: number;
  body: (Chunk | HeadingNode | Break)[];
  parent: HeadingNode | Root;
}

interface Root {
  kind: "root";
  body: (Chunk | HeadingNode | Break)[];
  parent: null;
}

const HEADING = /^(?:ATX|Setext)Heading([1-6])$/;

function headingText(ctx: RunCtx, node: SyntaxNode): string {
  const mark = node.getChild("HeaderMark");
  // ATX: text after the mark; setext: the whole first line (mark is the underline).
  const from = mark && mark.from === node.from ? mark.to : node.from;
  const to = mark && mark.from !== node.from ? mark.from : node.to;
  const scratch: RunCtx = { src: ctx.src, notes: [], warned: new Set() };
  return plainText(runsOf(scratch, node, from, to)).replace(/\s+#+\s*$/, "").trim();
}

function buildOutline(ctx: RunCtx, doc: SyntaxNode): Root {
  const root: Root = { kind: "root", body: [], parent: null };
  let current: Root | HeadingNode = root;

  const extend = (to: number): void => {
    for (let n: Root | HeadingNode = current; n.kind === "heading"; n = n.parent) n.to = Math.max(n.to, to);
  };

  for (let node = doc.firstChild; node; node = node.nextSibling) {
    const m = HEADING.exec(node.name);
    if (m) {
      let level = Number(m[1]);
      if (level === 1) {
        ctx.notes.push({
          severity: "warning",
          code: "heading/h1-in-body",
          message: "a level-1 heading in the body is read as a section heading (##) — the page title is the title field",
          from: node.from,
          to: node.to,
        });
        level = 2;
      }
      while (current.kind === "heading" && current.level >= level) current = current.parent;
      const heading: HeadingNode = {
        kind: "heading",
        level,
        title: headingText(ctx, node),
        from: node.from,
        to: node.to,
        body: [],
        parent: current,
      };
      current.body.push(heading);
      current = heading;
      extend(node.to);
      continue;
    }
    if (node.name === "HorizontalRule") {
      if (current.kind === "heading") current = current.parent;
      current.body.push({ kind: "break" });
      continue;
    }
    if (node.name === "CommentBlock" || node.name === "LinkReference") continue;
    current.body.push({ kind: "chunk", node, from: node.from, to: node.to });
    extend(node.to);
  }
  return root;
}

// ---------------------------------------------------------------------------
// Chunks → leaf blocks
// ---------------------------------------------------------------------------

interface BuildCtx extends RunCtx {
  bound: BoundItems | undefined;
  ids: IdMinter;
  /** Slug of the enclosing heading, for leaf ids. */
  scope: string;
  /** Leaf counter per scope, for leaf ids. */
  counters: Map<string, number>;
}

function leafId(ctx: BuildCtx, type: string): string {
  const key = `${ctx.scope}|${type}`;
  const n = (ctx.counters.get(key) ?? 0) + 1;
  ctx.counters.set(key, n);
  const base = ctx.scope === "" ? `${type}-${n}` : `${ctx.scope}-${type}-${n}`;
  return ctx.ids.mint(base);
}


/** A paragraph that is exactly one image, optionally surrounded by whitespace. */
function soleImage(node: SyntaxNode): SyntaxNode | null {
  const image = node.getChild("Image");
  if (!image) return null;
  let count = 0;
  for (let c = node.firstChild; c; c = c.nextSibling) count++;
  if (count !== 1) return null;
  return image;
}

function isItalicOnly(ctx: RunCtx, node: SyntaxNode): string | null {
  const em = node.getChild("Emphasis");
  if (!em || em.from !== node.from || em.to !== node.to) return null;
  let count = 0;
  for (let c = node.firstChild; c; c = c.nextSibling) count++;
  if (count !== 1) return null;
  const scratch: RunCtx = { src: ctx.src, notes: [], warned: new Set() };
  return plainText(runsOf(scratch, node));
}

function paragraphBlocks(ctx: BuildCtx, node: SyntaxNode): Block[] {
  const line = ctx.src.slice(node.from, node.to);
  // CTA lines — every line of the paragraph matches the syntax: one
  // action each, so two arrows on adjacent lines are two buttons.
  const ctas = line.split("\n").map((l) => parseCtaLine(l));
  if (ctas.length > 0 && ctas.every((cta) => cta !== null)) {
    return ctas.map(
      (cta): ActionBlock => ({
        id: leafId(ctx, "action"),
        type: "action",
        intent: cta!.intent,
        label: unescapeInline(cta!.label),
        target: cta!.target,
      }),
    );
  }
  const image = soleImage(node);
  if (image) {
    const { alt, target } = imageParts(ctx.src, image);
    const block: Block = {
      id: leafId(ctx, "media"),
      type: "media",
      intent: "illustration",
      ...(target !== "" ? { assetRef: target } : {}),
      alt,
    };
    if (target !== "" && !/^asset\./.test(target)) {
      ctx.notes.push({
        severity: "warning",
        code: "media/asset-ref",
        message: `image target "${target}" is not an asset reference (asset.*) — the schema will reject it`,
        from: node.from,
        to: node.to,
        blockId: block.id,
      });
    }
    return [block];
  }
  const runs = runsOf(ctx, node);
  if (plainText(runs).trim() === "") return [];
  const block: Block = { id: leafId(ctx, "text"), type: "text", content: runs };
  return [block];
}

/** A list, with nesting: each item's own paragraph is its runs and
 *  any list inside it becomes its `items`. A nested list that changes
 *  ordering records `ordered`; one that matches its parent leaves it
 *  implicit. Entries with no children keep the bare `InlineRun[]` form —
 *  the canonical shape. */
function listBlock(ctx: BuildCtx, node: SyntaxNode): Block[] {
  const entriesOf = (list: SyntaxNode, parentOrdered: boolean): ListEntry[] => {
    const out: ListEntry[] = [];
    for (const item of list.getChildren("ListItem")) {
      const para = item.getChild("Paragraph");
      const runs = para ? runsOf(ctx, para) : [];
      const nested = [...item.getChildren("BulletList"), ...item.getChildren("OrderedList")].sort(
        (a, b) => a.from - b.from,
      );
      const children: ListEntry[] = [];
      let childOrdered: boolean | undefined;
      for (const sub of nested) {
        const ordered = sub.name === "OrderedList";
        if (childOrdered === undefined) childOrdered = ordered;
        children.push(...entriesOf(sub, ordered));
      }
      const empty = plainText(runs).trim() === "";
      if (empty && children.length === 0) continue;
      if (children.length === 0) {
        out.push(runs);
        continue;
      }
      out.push({
        content: runs,
        ...(childOrdered !== undefined && childOrdered !== parentOrdered ? { ordered: childOrdered } : {}),
        items: children,
      });
    }
    return out;
  };
  const ordered = node.name === "OrderedList";
  const items = entriesOf(node, ordered);
  if (items.length === 0) return [];
  const block: Block = { id: leafId(ctx, "list"), type: "list", ordered, items };
  return [block];
}

const ATTRIBUTION = /^[—–-]\s*(.+)$/;

function quoteBlocks(ctx: BuildCtx, node: SyntaxNode): Block[] {
  const paragraphs = node.getChildren("Paragraph");
  const runsPer = paragraphs.map((p) => runsOf(ctx, p));
  // Paragraph runs inside a blockquote keep soft line breaks as "\n"; the
  // attribution is the LAST line of the last paragraph (serialize.ts emits
  // it as its own `> — …` line, which markdown folds into the paragraph).
  let attribution: { name: string; role?: string; org?: string } | undefined;
  const last = runsPer[runsPer.length - 1];
  if (last && last.length > 0) {
    const text = plainText(last);
    const lines = text.split("\n");
    const tail = lines[lines.length - 1]?.trim() ?? "";
    const m = ATTRIBUTION.exec(tail);
    if (m && lines.length >= 1) {
      const parts = m[1]!.split(",").map((s) => s.trim());
      const [name, role, org] = parts;
      if (name) {
        attribution = { name, ...(role ? { role } : {}), ...(org ? { org } : {}) };
        // Drop the attribution line from the runs.
        const cut = text.lastIndexOf("\n");
        if (cut === -1) runsPer[runsPer.length - 1] = [];
        else runsPer[runsPer.length - 1] = trimRuns(last, cut);
      }
    }
  }
  const content: InlineRun[] = [];
  for (const [i, runs] of runsPer.entries()) {
    if (runs.length === 0) continue;
    if (content.length > 0 && i > 0) pushRun(content, "\n", new Set(), undefined);
    for (const run of runs) {
      const marks = new Set(run.marks ?? []);
      pushRun(content, run.t, marks, run.target);
    }
  }
  if (attribution === undefined) {
    const block: Block = { id: leafId(ctx, "text"), type: "text", role: "pull-quote", content };
    ctx.notes.push({
      severity: "warning",
      code: "quote/unattributed",
      message: "a blockquote without a `— Name, Role, Org` attribution line derives as a pull-quote paragraph (a quote requires attribution)",
      from: node.from,
      to: node.to,
      blockId: block.id,
    });
    return [block];
  }
  const block: Block = { id: leafId(ctx, "quote"), type: "quote", content, attribution };
  return [block];
}

/** Keep the runs' text up to `cut` characters of their joined plain text. */
function trimRuns(runs: InlineRun[], cut: number): InlineRun[] {
  const out: InlineRun[] = [];
  let seen = 0;
  for (const run of runs) {
    if (seen >= cut) break;
    const keep = Math.min(run.t.length, cut - seen);
    const text = run.t.slice(0, keep);
    seen += run.t.length;
    if (text !== "") out.push({ ...run, t: text });
  }
  // Trailing whitespace before the attribution line is not content.
  const last = out[out.length - 1];
  if (last) {
    last.t = last.t.replace(/\s+$/, "");
    if (last.t === "") out.pop();
  }
  return out;
}

function fencedBlocks(ctx: BuildCtx, node: SyntaxNode): Block[] {
  const info = node.getChild("CodeInfo");
  const text = node.getChild("CodeText");
  const infoText = info ? ctx.src.slice(info.from, info.to).trim() : "";
  const body = text ? ctx.src.slice(text.from, text.to) : "";
  // Convention 14: ```pages { …binding… } ``` → a bound group.
  if (infoText === "pages") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      parsed = undefined;
      ctx.notes.push({
        severity: "warning",
        code: "binding/json",
        message: `the pages block is not valid JSON (${error instanceof Error ? error.message : String(error)}) — kept as text`,
        from: node.from,
        to: node.to,
      });
    }
    const checked = parsed === undefined ? null : BindingSchema.safeParse(parsed);
    if (checked !== null && !checked.success) {
      ctx.notes.push({
        severity: "warning",
        code: "binding/shape",
        message: `the pages block is not a binding: ${checked.error.issues.map((i) => i.message).join("; ")} — kept as text`,
        from: node.from,
        to: node.to,
      });
    }
    if (checked !== null && checked.success) {
      const id = leafId(ctx, "pages");
      const items = ctx.bound?.(checked.data, id);
      if (items === undefined) {
        ctx.notes.push({
          severity: "warning",
          code: "binding/unmaterialized",
          message: "this pages block is new or its binding changed — Outboard Data cannot materialize a binding (the registry's engine does), so it derives empty",
          from: node.from,
          to: node.to,
          blockId: id,
        });
      }
      return [{ id, type: "group", binding: checked.data, items: items ?? [] }];
    }
    const fallback: Block = { id: leafId(ctx, "text"), type: "text", content: [{ t: body }] };
    return body.trim() === "" ? [] : [fallback];
  }
  const embed = /^embed\s+(\S+)$/.exec(infoText);
  if (embed) {
    let props: Record<string, unknown> | undefined;
    if (body.trim() !== "") {
      try {
        const parsed: unknown = JSON.parse(body);
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          props = parsed as Record<string, unknown>;
        } else {
          throw new Error("props must be a JSON object");
        }
      } catch (error) {
        ctx.notes.push({
          severity: "warning",
          code: "embed/props",
          message: `embed props are not a JSON object (${error instanceof Error ? error.message : String(error)}) — ignored`,
          from: node.from,
          to: node.to,
        });
      }
    }
    const block: Block = {
      id: leafId(ctx, "embed"),
      type: "embed",
      component: embed[1]!,
      ...(props !== undefined ? { props } : {}),
    };
    return [block];
  }
  // Any other fence is a code block: the info string's first word
  // is the language, the body the text as written. An empty fence is nothing.
  return codeBlock(ctx, node, infoText, body);
}

function codeBlock(ctx: BuildCtx, node: SyntaxNode, infoText: string, body: string): Block[] {
  const lang = infoText.split(/\s+/)[0] ?? "";
  const code: Block = { id: leafId(ctx, "code"), type: "code", ...(lang !== "" && /^[a-z0-9+#.-]*$/i.test(lang) ? { lang } : {}), text: body.replace(/\n$/, "") };
  return body.trim() === "" ? [] : [code];
}

function tableBlock(ctx: BuildCtx, node: SyntaxNode): Block[] {
  // A pipe table is items with attributes: the header's
  // cells after the first are the items, each row's first cell is an
  // attribute key. A cell that is one claim-citing run cites the claim.
  const value = (c: SyntaxNode | null): AttrValue | undefined => {
    if (!c) return undefined;
    const runs = runsOf(ctx, c);
    const only = runs.length === 1 ? runs[0] : undefined;
    if (only?.claimRef !== undefined && only.t.trim() !== "") return { claimRef: only.claimRef };
    return cellValue(plainText(runs));
  };
  // Lezer emits no TableCell for an empty cell (`| | Free |`), so cells are
  // read between delimiters: a gap with no cell node is an empty cell.
  const cellsOf = (row: SyntaxNode): (SyntaxNode | null)[] => {
    const out: (SyntaxNode | null)[] = [];
    let pending: SyntaxNode | null = null;
    let open = false;
    for (let c = row.firstChild; c; c = c.nextSibling) {
      if (c.name === "TableDelimiter") {
        if (open) out.push(pending);
        pending = null;
        open = true;
      } else if (c.name === "TableCell") {
        pending = c;
      }
    }
    return out;
  };
  const header = node.getChild("TableHeader");
  const columns = header ? cellsOf(header).map((c) => (c ? plainText(runsOf(ctx, c)).trim() : "")) : [];
  const rows = node.getChildren("TableRow").map((row) => {
    const [label, ...cells] = cellsOf(row);
    return { label: label ? plainText(runsOf(ctx, label)) : "", cells: cells.map(value) };
  });
  const read = itemsFromTable(columns, rows);
  if (read.length === 0) return [];
  const first = read[0]!;
  const id = ctx.ids.mint(`${slugify(first.title ?? "") || "items"}-group`);
  const items = read.map((it) => {
    const item: ItemBlock = { id: ctx.ids.mint(slugify(it.title ?? "") || "item"), type: "item", ...(it.title !== undefined ? { title: it.title } : {}), ...(it.attrs !== undefined ? { attrs: it.attrs } : {}), blocks: [] };
    return item;
  });
  const block: Block = { id, type: "group", items };
  ctx.notes.push({
    severity: "info",
    code: "table/items",
    message: `a table reads as ${items.length} items with attributes — its columns are the items, its row labels the keys`,
    from: node.from,
    to: node.to,
    blockId: id,
  });
  return [block];
}

function chunkBlocks(ctx: BuildCtx, chunk: Chunk): Block[] {
  const { node } = chunk;
  switch (node.name) {
    case "Paragraph":
      return paragraphBlocks(ctx, node);
    case "BulletList":
    case "OrderedList":
      return listBlock(ctx, node);
    case "Blockquote":
      return quoteBlocks(ctx, node);
    case "FencedCode":
      return fencedBlocks(ctx, node);
    case "CodeBlock": {
      // Indented code is a code block too; it is written back as a fence.
      const body = ctx.src.slice(node.from, node.to).replace(/^(?: {4}|\t)/gm, "");
      return codeBlock(ctx, node, "", body);
    }
    case "Table":
      return tableBlock(ctx, node);
    case "HTMLBlock": {
      const block: Block = {
        id: leafId(ctx, "text"),
        type: "text",
        content: [{ t: ctx.src.slice(node.from, node.to) }],
      };
      ctx.notes.push({
        severity: "warning",
        code: "html/as-text",
        message: "raw HTML has no corpus type — kept as a plain paragraph",
        from: node.from,
        to: node.to,
        blockId: block.id,
      });
      return [block];
    }
    default: {
      const text = ctx.src.slice(node.from, node.to);
      if (text.trim() === "") return [];
      const block: Block = { id: leafId(ctx, "text"), type: "text", content: [{ t: text }] };
      ctx.notes.push({
        severity: "warning",
        code: "block/unknown",
        message: `unhandled markdown construct ${node.name} — kept as a plain paragraph`,
        from: node.from,
        to: node.to,
        blockId: block.id,
      });
      return [block];
    }
  }
}

// ---------------------------------------------------------------------------
// Outline → blocks
// ---------------------------------------------------------------------------

type Run = { level: number; nodes: HeadingNode[] };

/** Split a container body into runs of same-level sibling headings and the
 *  chunks between them, in document order. */
function segments(body: (Chunk | HeadingNode | Break)[]): (Chunk | Run)[] {
  const out: (Chunk | Run)[] = [];
  let broken = false;
  for (const entry of body) {
    if (entry.kind === "break") {
      broken = true;
      continue;
    }
    if (entry.kind === "chunk") {
      out.push(entry);
      broken = false;
      continue;
    }
    const last = out[out.length - 1];
    if (!broken && last && "nodes" in last && last.level === entry.level) last.nodes.push(entry);
    else out.push({ level: entry.level, nodes: [entry] });
    broken = false;
  }
  return out;
}

function withScope<T>(ctx: BuildCtx, scope: string, fn: () => T): T {
  const previous = ctx.scope;
  ctx.scope = scope;
  try {
    return fn();
  } finally {
    ctx.scope = previous;
  }
}

function sectionBlock(ctx: BuildCtx, heading: HeadingNode): Block {
  const id = ctx.ids.mint(slugify(heading.title) || "section");
  const scope = id.slice(2);
  const body = [...heading.body];
  let subtitle: string | undefined;
  const first = body[0];
  if (first && first.kind === "chunk" && first.node.name === "Paragraph") {
    const italic = isItalicOnly(ctx, first.node);
    if (italic !== null) {
      subtitle = italic;
      body.shift();
      ctx.notes.push({
        severity: "info",
        code: "section/subtitle",
        message: `the italic line under "${heading.title}" is its subtitle`,
        from: first.from,
        to: first.to,
        blockId: id,
      });
    }
  }
  const blocks = withScope(ctx, scope, () => bodyBlocks(ctx, body, false));
  const block: Block = {
    id,
    type: "section",
    ...(heading.title !== "" ? { title: heading.title } : {}),
    ...(subtitle !== undefined ? { subtitle } : {}),
    blocks,
  };
  return block;
}

function itemBlock(ctx: BuildCtx, heading: HeadingNode): ItemBlock {
  const id = ctx.ids.mint(slugify(heading.title) || "item");
  const scope = id.slice(2);
  const body = [...heading.body];
  let attrs: Record<string, AttrValue> | undefined;
  const first = body[0];
  if (first && first.kind === "chunk" && first.node.name === "Paragraph") {
    const scratch: RunCtx = { src: ctx.src, notes: [], warned: new Set() };
    const text = plainText(runsOf(scratch, first.node));
    if (!text.includes("\n")) {
      const parsed = parseAttrsLine(text);
      if (parsed) {
        attrs = parsed;
        body.shift();
        ctx.notes.push({
          severity: "info",
          code: "item/attrs",
          message: `"${heading.title}": ${Object.keys(parsed).join(", ")} read as attributes`,
          from: first.from,
          to: first.to,
          blockId: id,
        });
      }
    }
  }
  const blocks = withScope(ctx, scope, () => bodyBlocks(ctx, body, false));
  const block: ItemBlock = {
    id,
    type: "item",
    ...(heading.title !== "" ? { title: heading.title } : {}),
    ...(attrs !== undefined ? { attrs } : {}),
    blocks,
  };
  return block;
}

function bodyBlocks(ctx: BuildCtx, body: (Chunk | HeadingNode | Break)[], root: boolean): Block[] {
  const out: Block[] = [];
  for (const segment of segments(body)) {
    if ("kind" in segment) {
      out.push(...chunkBlocks(ctx, segment));
      continue;
    }
    // Rule 1: at the root, every level-2 heading is a section.
    if (root && segment.level === 2) {
      for (const heading of segment.nodes) out.push(sectionBlock(ctx, heading));
      continue;
    }
    if (root) {
      const first = segment.nodes[0]!;
      ctx.notes.push({
        severity: "info",
        code: "heading/top-level-run",
        message:
          segment.nodes.length >= 2
            ? `${segment.nodes.length} level-${segment.level} headings at the top level derive as a group of items`
            : `a lone level-${segment.level} heading at the top level derives as a section`,
        from: first.from,
        to: first.to,
      });
    }
    // Rule 2: two or more sibling sub-headings are a group of items; one is
    // a nested section.
    if (segment.nodes.length >= 2) {
      const first = segment.nodes[0]!;
      const id = ctx.ids.mint(`${slugify(first.title) || "items"}-group`);
      const items = segment.nodes.map((heading) => itemBlock(ctx, heading));
      out.push({ id, type: "group", items });
    } else {
      out.push(sectionBlock(ctx, segment.nodes[0]!));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/** The items a bound group holds for its binding, ids under the group's
 *  fresh `id` — or undefined when they cannot be had. Derive asks for every
 *  ```pages fence (convention 14); the loop answers from the stored page. */
export type BoundItems = (binding: Binding, id: string) => ItemBlock[] | undefined;

export interface DeriveOptions {
  bound?: BoundItems;
}

/** Derive the BODY of a page: Markdown → blocks + notes. */
export function deriveContent(body: string, options: DeriveOptions = {}): DerivedContent {
  const tree = parser.parse(body);
  const ctx: BuildCtx = {
    src: body,
    notes: [],
    warned: new Set(),
    bound: options.bound,
    ids: new IdMinter(),
    scope: "",
    counters: new Map(),
  };
  const outline = buildOutline(ctx, tree.topNode);
  return { blocks: bodyBlocks(ctx, outline.body, true), notes: ctx.notes };
}

/** A whole ContentDoc from the document: the body derived, title and
 *  description from the document (an empty title keeps the stored one, an
 *  empty description is absent), everything else from `stored`. */
export function deriveDocument(stored: ContentDoc, draft: { title: string; description: string; body: string }, options: DeriveOptions = {}): DerivedDocument {
  const derived = deriveContent(draft.body, options);
  const title = draft.title.trim();
  const description = draft.description.trim();
  // Spread, then delete: the stored key order is the file's.
  const meta: PageMeta = { ...stored.meta, title: title === "" ? stored.meta.title : title, ...(description !== "" ? { description } : {}) };
  if (description === "") delete meta.description;
  return { ...derived, doc: { $schema: "corpus/content/v0.1", id: stored.id, meta, blocks: derived.blocks } };
}
