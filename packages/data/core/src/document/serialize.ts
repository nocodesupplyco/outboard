import type {
  ActionBlock,
  Block,
  CodeBlock,
  ContentDoc,
  EmbedBlock,
  GroupBlock,
  InlineRun,
  ItemBlock,
  ListBlock,
  ListEntry,
  MediaBlock,
  QuoteBlock,
  SectionBlock,
  TextBlock,
} from "@nocodesupplyco/outboard-schema";
import { attrText, listEntryChildren, listEntryOrdered, listEntryRuns } from "@nocodesupplyco/outboard-schema";
import { formatCtaLine } from "./syntax.js";

/**
 * ContentDoc → Markdown, deterministic: the document a page is edited as.
 * derive.ts is its inverse, and the two are tested as a round trip over the
 * fixture corpus. Every choice is recorded here — the derive contract.
 *
 * Conventions followed from the direction doc:
 * - §3.1: an h2 opens a section; leaf types map 1:1 (paragraph ⇔ text,
 *   list ⇔ list, blockquote ⇔ quote, image ⇔ media). There is no table
 *   block: a comparison is items with attrs, which
 *   derive also reads from a pipe table; the serializer writes items as
 *   headings and attrs lines, or a matrix as a table (convention 15).
 * - §3.4: link and image targets are corpus refs (`page.*`, `asset.*`),
 *   never URLs; quote attribution is a `> — Name, Role, Org` line. The
 *   bold-wrapped-link-means-primary convention is retired (convention 12).
 * - Canonical mark order (em, strong, link): em renders innermost, then
 *   strong, then the link brackets — `[***text***](page.x)` at maximum.
 *
 * Choices this file makes beyond the doc (each is derive-contract input):
 * 1. No YAML frontmatter, and no H1. The body starts at the first `##`;
 *    `meta.title` and `meta.description` are the document's own title and
 *    description fields, so `serializeDocument(doc)` is `{ title,
 *    description, body }`. id, intent, canonicalUrl and properties stay out
 *    of the document and are kept from the stored page. A `#` line in the
 *    body is an over-promoted section heading (derive warns, reads `##`).
 * 2. Heading depth: a section heading is `#`.repeat(nesting + 2), i.e. a
 *    top-level section is `##`. An item's heading is ONE LEVEL DEEPER than a
 *    section heading would be in the group's slot — the invisible group
 *    occupies a section slot — so a top-level group's items are `###`. This
 *    keeps items strictly below the preceding heading (§3.1 rule 2 needs
 *    sibling sub-headings to read a group) and accepts the known
 *    one-level-deeper derive nesting (§3.3 ambiguity 4), which the
 *    reconciler absorbs. Depth is capped at h6.
 * 3. Untitled sections and untitled items emit no heading — their children
 *    render in place, so the container is invisible in Markdown. Derive
 *    cannot bring it back; `pageToDocument` reports such blocks as
 *    `unsupported` (index.ts).
 * 4. Item `attrs` are one compact line directly under the item heading:
 *    `key: value · key: value`, insertion order, `String(value)` for a
 *    literal and `@claim.x` for an attribute that cites a claim.
 *    Attr typing is lexical from there on (§3.4 records the cost:
 *    19 and "19" collapse).
 * 5. `claimRef` on any run or quote has no Markdown home: the text
 *    renders plainly and the binding comes back through carry.ts. Likewise
 *    roles and media intent are not serialized. (Action intent is —
 *    convention 12.)
 * 6. Ordered lists number sequentially from 1 (`1.`, `2.`, …).
 * 7. (Retired: `stat` is an item whose `value` cites a claim.)
 * 8. `media` with an omitted assetRef renders an empty target: `![alt]()`.
 * 9. `embed` → a fenced code block whose info string is `embed <component>`
 *    and whose body is the props as two-space-indented JSON (omitted when
 *    there are no props). A fence keeps the payload inert.
 * 10. Escaping is minimal: `\`, backtick, `*`, `_`, `[`, `]` are
 *     backslash-escaped inside prose; and a plain paragraph line that would
 *     start a block construct (`#`, `>`, `-`, `+`, `N.`, `N)`) gets its
 *     first character escaped.
 * 11. Blocks are separated by exactly one blank line; the document ends
 *     with a single trailing newline.
 * 12. `action` → an explicit CTA line, `→ [Label](target)`, alone on its
 *     line, intent as a trailing brace suffix (syntax.ts). A paragraph that
 *     is only a link, bold or not, is just a paragraph.
 * 13. A thematic break (`---`) closes the innermost heading container.
 *     Markdown has no other way to say "this section is over" short of the
 *     next heading, so without it a group's items would swallow whatever
 *     follows them, and a top-level group would nest inside the section
 *     before it. The rule is emitted exactly where derive needs it: before
 *     a sibling that is not a titled section, whenever the sibling before it
 *     opened a heading (a titled section, a group, or an item) — one rule
 *     per container still open at its end, so a section that ends in a
 *     group of items is closed by two. Derive reads each as a pop.
 * 14. A bound group is a fenced block, ```` ```pages ````, whose body
 *     is the binding as JSON. Its materialized items never enter the
 *     document; derive takes them back from the stored page's bound group
 *     with the same binding. Outboard Data cannot materialize a binding (that
 *     is the registry's engine), so a changed or new binding is an error
 *     there.
 * 15. A matrix is a pipe table. A group of two or more items that
 *     are each a title and attributes only — no prose, no media — sharing
 *     two or more attribute keys between them writes as a GFM table: the
 *     header's first cell empty, then the items; one row per key, the
 *     items' key orders merged so a typed row order survives an item that
 *     skips a row; a cell is the value as the attrs line would write it,
 *     "—" where the item has no value for that key. It is exactly what
 *     derive reads back as those items.
 *     A stats group (one key) and any item with prose stay
 *     headings with attrs lines; the table opens no heading container.
 */

const INLINE_ESCAPE = /[\\`*_[\]]/g;

export function escapeInline(text: string): string {
  return text.replace(INLINE_ESCAPE, (c) => `\\${c}`);
}

/** Escape a line that would otherwise open a block construct. */
export function escapeBlockStart(line: string): string {
  // A backslash before a digit is no escape: a number's delimiter takes it.
  const n = /^(\d+)([.)])(\s|$)/.exec(line);
  if (n) return `${n[1]}\\${line.slice(n[1]!.length)}`;
  return (/^#{1,6}(?:\s|$)/.test(line) || /^[>+-](?:\s|$)/.test(line)) ? `\\${line}` : line;
}

function serializeRun(run: InlineRun): string {
  // Emphasis markers must hug non-whitespace: keep any leading/trailing
  // whitespace of the run outside the markers.
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(run.t) as RegExpExecArray;
  const [, lead = "", core = "", trail = ""] = m;
  let s = escapeInline(core);
  const marks = new Set(run.marks ?? []);
  if (s !== "") {
    if (marks.has("em")) s = `*${s}*`;
    if (marks.has("strong")) s = `**${s}**`;
  }
  if (marks.has("link")) s = `[${s}](${run.target ?? ""})`;
  return lead + s + trail;
}

export function serializeRuns(runs: InlineRun[]): string {
  return runs.map(serializeRun).join("");
}

function heading(depth: number, title: string): string {
  return `${"#".repeat(Math.min(depth, 6))} ${escapeInline(title)}`;
}

// ---------------------------------------------------------------------------
// Block emitters — each returns Markdown "chunks" joined by blank lines.
// `depth` is the heading level of the enclosing container (1 = the page).
// ---------------------------------------------------------------------------

/** A paragraph's runs as the Markdown a text block is written as. */
export function serializeParagraph(runs: InlineRun[]): string {
  return serializeRuns(runs).split("\n").map(escapeBlockStart).join("\n");
}

function emitText(block: TextBlock): string[] {
  const paragraph = serializeParagraph(block.content);
  return paragraph.trim() === "" ? [] : [paragraph];
}

function emitList(block: ListBlock): string[] {
  // Nesting: a nested list is indented by the width of its parent's
  // marker ("- " is 2, "1. " is 3, "10. " is 4) — CommonMark reads a child
  // list only when it is indented at least that far. Ordering inherits the
  // parent's unless the entry sets its own.
  const lines: string[] = [];
  const visit = (entries: ListEntry[], ordered: boolean, indent: string): void => {
    entries.forEach((entry, i) => {
      const marker = ordered ? `${i + 1}. ` : "- ";
      lines.push(`${indent}${marker}${serializeRuns(listEntryRuns(entry))}`);
      const children = listEntryChildren(entry);
      if (children.length > 0) visit(children, listEntryOrdered(entry, ordered), indent + " ".repeat(marker.length));
    });
  };
  visit(block.items, block.ordered, "");
  return lines.length === 0 ? [] : [lines.join("\n")];
}

function emitQuote(block: QuoteBlock): string[] {
  const { name, role, org } = block.attribution;
  const attribution = [name, role, org].filter((p): p is string => p !== undefined && p !== "");
  const lines = serializeRuns(block.content)
    .split("\n")
    .map((line) => `> ${line}`);
  lines.push(`> — ${attribution.map(escapeInline).join(", ")}`);
  return [lines.join("\n")];
}

function emitAction(block: ActionBlock): string[] {
  return [formatCtaLine(escapeInline(block.label), block.target, block.intent)];
}

function emitMedia(block: MediaBlock): string[] {
  return [`![${escapeInline(block.alt)}](${block.assetRef ?? ""})`];
}

/** A code block is a fence: the language on the opening line, the
 *  text as written; a fence long enough that the text's own backticks
 *  cannot close it. */
function emitCode(block: CodeBlock): string[] {
  const longest = Math.max(2, ...[...block.text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return [[`${fence}${block.lang ?? ""}`, block.text, fence].join("\n")];
}

function emitEmbed(block: EmbedBlock): string[] {
  const body = block.props === undefined ? [] : [JSON.stringify(block.props, null, 2)];
  return [[`\`\`\`embed ${block.component}`, ...body, "```"].join("\n")];
}

function emitSection(block: SectionBlock, depth: number): string[] {
  const chunks: string[] = [];
  let childDepth = depth;
  if (block.title !== undefined && block.title !== "") {
    childDepth = depth + 1;
    chunks.push(heading(childDepth, block.title));
    if (block.subtitle !== undefined && block.subtitle !== "") chunks.push(`*${escapeInline(block.subtitle)}*`);
  }
  chunks.push(...emitBlocks(block.blocks, childDepth));
  return chunks;
}

function emitItem(block: ItemBlock, itemDepth: number): string[] {
  const chunks: string[] = [];
  if (block.title !== undefined && block.title !== "") chunks.push(heading(itemDepth, block.title));
  if (block.attrs !== undefined && Object.keys(block.attrs).length > 0) {
    chunks.push(
      Object.entries(block.attrs)
        .map(([key, value]) => `${escapeInline(key)}: ${escapeInline(attrText(value))}`)
        .join(" · "),
    );
  }
  chunks.push(...emitBlocks(block.blocks, itemDepth));
  return chunks;
}

function emitGroup(block: GroupBlock, depth: number): string[] {
  // Convention 14: the document holds the BINDING, never the copies.
  if (block.binding !== undefined) return [["```pages", JSON.stringify(block.binding, null, 2), "```"].join("\n")];
  if (isMatrix(block)) return [emitMatrix(block)];
  // The group itself is invisible; it occupies a section slot (depth + 1),
  // so its items head one level deeper still (depth + 2). See choice 2.
  return block.items.flatMap((item) => emitItem(item, depth + 2));
}

/** Two or more items that are each a title and attributes only, sharing
 *  two or more keys between them (convention 15). */
export function isMatrix(block: GroupBlock): boolean {
  if (block.binding !== undefined || block.items.length < 2) return false;
  const keys = new Set<string>();
  for (const item of block.items) {
    if (item.title === undefined || item.title === "" || item.blocks.length > 0) return false;
    const own = Object.keys(item.attrs ?? {});
    if (own.length === 0) return false;
    for (const key of own) keys.add(key);
  }
  return keys.size >= 2;
}

function escapeCell(text: string): string {
  return escapeInline(text).replace(/\|/g, "\\|").replace(/\n/g, " ");
}

/** The row order: every item's key order merged, a key not yet placed
 *  going in before the next key of that item that already is — so the
 *  order a table was typed in survives an item that skips a row. */
export function matrixKeys(items: readonly ItemBlock[]): string[] {
  const keys: string[] = [];
  for (const item of items) {
    const own = Object.keys(item.attrs ?? {});
    own.forEach((key, i) => {
      if (keys.includes(key)) return;
      const anchor = own.slice(i + 1).find((later) => keys.includes(later));
      keys.splice(anchor === undefined ? keys.length : keys.indexOf(anchor), 0, key);
    });
  }
  return keys;
}

function emitMatrix(block: GroupBlock): string {
  const keys = matrixKeys(block.items);
  const row = (cells: string[]) => `|${cells.map((cell) => (cell === "" ? " " : ` ${cell} `)).join("|")}|`;
  const header = row(["", ...block.items.map((item) => escapeCell(item.title ?? ""))]);
  const rule = row(["---", ...block.items.map(() => "---")]);
  const rows = keys.map((key) => row([escapeCell(key), ...block.items.map((item) => (item.attrs?.[key] === undefined ? "—" : escapeCell(attrText(item.attrs[key]!))))]));
  return [header, rule, ...rows].join("\n");
}

function emitBlock(block: Block, depth: number): string[] {
  switch (block.type) {
    case "section":
      return emitSection(block, depth);
    case "text":
      return emitText(block);
    case "list":
      return emitList(block);
    case "media":
      return emitMedia(block);
    case "group":
      return emitGroup(block, depth);
    case "item":
      // A stray item outside a group heads like a nested section would.
      return emitItem(block, depth + 1);
    case "quote":
      return emitQuote(block);
    case "action":
      return emitAction(block);
    case "embed":
      return emitEmbed(block);
    case "code":
      return emitCode(block);
  }
}

/** Did this block open a heading container in the Markdown (convention 13)? */
function opensHeading(block: Block): boolean {
  return (block.type === "section" && block.title !== undefined && block.title !== "") || (block.type === "group" && !isMatrix(block) && block.binding === undefined) || block.type === "item";
}

/** How many heading containers a block leaves open at its end: itself when
 *  it heads one (a titled section, an item — a group is invisible, its
 *  items are the containers), plus whatever its last child leaves open.
 *  Derive pops one per rule, so a section that ends in a group of items
 *  needs two (stats are such a group). */
function openDepth(block: Block): number {
  const own = block.type === "item" || (block.type === "section" && opensHeading(block)) ? 1 : 0;
  const last = block.type === "section" || block.type === "item" ? block.blocks[block.blocks.length - 1] : block.type === "group" && opensHeading(block) ? block.items[block.items.length - 1] : undefined;
  return own + (last !== undefined ? openDepth(last) : 0);
}

function emitBlocks(blocks: Block[], depth: number): string[] {
  const chunks: string[] = [];
  let previous: Block | null = null;
  for (const block of blocks) {
    const emitted = emitBlock(block, depth);
    if (emitted.length === 0) continue;
    // Convention 13: close the previous heading containers when the next
    // sibling would otherwise fall inside them — one rule per open level.
    if (previous !== null && opensHeading(previous) && !(block.type === "section" && opensHeading(block))) {
      for (let open = Math.max(openDepth(previous), 1); open > 0; open--) chunks.push("---");
    }
    chunks.push(...emitted);
    previous = block;
  }
  return chunks;
}

/** A ContentDoc's body as Markdown (no title, no frontmatter — choice 1).
 *  The same doc always yields byte-identical output; an empty body is a
 *  single newline. */
export function markdownSerialize(doc: ContentDoc): string {
  return `${emitBlocks(doc.blocks, 1).join("\n\n")}\n`;
}
