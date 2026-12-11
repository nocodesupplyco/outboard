// The editor's model: a page's text as a flat list of blocks, each
// holding inline runs — the shape of Portable Text and of Outboard Data's own
// page JSON. Lists are flat items with a level, as Notion keeps them, so
// every block is one line of the editor and every position is a block and
// an offset into its text. Everything here is pure: an edit takes blocks and
// returns new ones, and a block that did not change is the same object, so
// the serializer can give back the source of every untouched block as it was.

export type Mark = "strong" | "em" | "code";
export const MARK_ORDER: readonly Mark[] = ["em", "strong", "code"];

export interface Run {
  text: string;
  marks?: Mark[];
  href?: string;
}

export type BlockType = "p" | "h" | "li" | "quote" | "code" | "hr" | "raw" | "button" | "embed";

/** A button's styles: Outboard Data's action intents, in the editor's words. */
export const BUTTON_STYLES = [
  { intent: "primary-convert", label: "Primary" },
  { intent: "secondary", label: "Secondary" },
  { intent: "learn", label: "Learn more" },
  { intent: "contact", label: "Contact" },
] as const;
export type ButtonIntent = (typeof BUTTON_STYLES)[number]["intent"];

/** Where a block came from in the Markdown it was read from: which unit
 *  (a list is one unit of several items) and its place in it. A block that
 *  carries one is unchanged since it was read. */
export interface Origin {
  unit: number;
  index: number;
  size: number;
}

export interface Block {
  key: string;
  type: BlockType;
  /** p, h, li, quote. */
  runs: Run[];
  /** h: 1–6. li: nesting, 0 at the margin. */
  level?: number;
  /** li. */
  list?: "bullet" | "number";
  /** code: the language on its fence. */
  lang?: string;
  /** code: its text. raw: its Markdown source, kept as written. */
  text?: string;
  /** raw: what it is, in a word ("Table", "Image"). */
  label?: string;
  /** button: where it goes, and its style. Its label is `text`. */
  target?: string;
  intent?: ButtonIntent;
  /** embed: Outboard Data's embed block — the site's component by name, and its props. */
  component?: string;
  props?: Record<string, unknown>;
  origin?: Origin;
}

export interface Pos {
  b: number;
  o: number;
}

export interface Sel {
  anchor: Pos;
  focus: Pos;
}

let counter = 0;
export const newKey = (): string => `k${(++counter).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const isTextual = (b: Block): boolean => b.type === "p" || b.type === "h" || b.type === "li" || b.type === "quote";
export const isEditable = (b: Block): boolean => isTextual(b) || b.type === "code";

export function para(runs: Run[] = []): Block {
  return { key: newKey(), type: "p", runs };
}

// ---------------------------------------------------------------- runs

const sameMarks = (a: Mark[] | undefined, b: Mark[] | undefined): boolean => {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((m) => y.includes(m));
};
const sameStyle = (a: Run, b: Run): boolean => sameMarks(a.marks, b.marks) && (a.href ?? null) === (b.href ?? null);

function makeRun(text: string, marks: Mark[] | undefined, href: string | undefined): Run {
  const run: Run = { text };
  const sorted = MARK_ORDER.filter((m) => marks?.includes(m));
  if (sorted.length > 0) run.marks = sorted;
  if (href !== undefined && href !== "") run.href = href;
  return run;
}

/** Adjacent runs of one style merged, empty runs dropped. */
export function normalize(runs: Run[]): Run[] {
  const out: Run[] = [];
  for (const r of runs) {
    if (r.text === "") continue;
    const last = out[out.length - 1];
    if (last && sameStyle(last, r)) out[out.length - 1] = makeRun(last.text + r.text, last.marks, last.href);
    else out.push(makeRun(r.text, r.marks, r.href));
  }
  return out;
}

export const runsText = (runs: Run[]): string => runs.map((r) => r.text).join("");

export function blockText(b: Block): string {
  if (isTextual(b)) return runsText(b.runs);
  return b.type === "code" ? (b.text ?? "") : "";
}

export function blockLength(b: Block): number {
  return blockText(b).length;
}

export function sliceRuns(runs: Run[], from: number, to = Infinity): Run[] {
  const out: Run[] = [];
  let at = 0;
  for (const r of runs) {
    const end = at + r.text.length;
    const s = Math.max(from, at);
    const e = Math.min(to, end);
    if (e > s) out.push(makeRun(r.text.slice(s - at, e - at), r.marks, r.href));
    at = end;
  }
  return out;
}

/** The style typing at `o` takes: the run before the caret, or after it at
 *  the start — but a link never extends past its end. */
export function styleAt(runs: Run[], o: number): Pick<Run, "marks" | "href"> {
  let at = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    const end = at + r.text.length;
    if (o > at && o <= end) {
      if (o === end && r.href) {
        const next = runs[i + 1];
        return { ...(r.marks ? { marks: r.marks } : {}), ...(next?.href === r.href ? { href: r.href } : {}) };
      }
      return { ...(r.marks ? { marks: r.marks } : {}), ...(r.href ? { href: r.href } : {}) };
    }
    at = end;
  }
  const first = runs[0];
  return o === 0 && first?.marks ? { marks: first.marks } : {};
}

export function insertIntoRuns(runs: Run[], o: number, text: string, style?: Pick<Run, "marks" | "href">): Run[] {
  const s = style ?? styleAt(runs, o);
  return normalize([...sliceRuns(runs, 0, o), makeRun(text, s.marks, s.href), ...sliceRuns(runs, o)]);
}

// ---------------------------------------------------------------- positions

export const cmp = (a: Pos, b: Pos): number => (a.b - b.b) || (a.o - b.o);
export const ordered = (s: Sel): [Pos, Pos] => (cmp(s.anchor, s.focus) <= 0 ? [s.anchor, s.focus] : [s.focus, s.anchor]);
export const collapsed = (s: Sel): boolean => cmp(s.anchor, s.focus) === 0;
export const caret = (p: Pos): Sel => ({ anchor: p, focus: p });

/** A copy of a block with new content; it loses its origin (it changed). */
function edit(b: Block, patch: Partial<Block>): Block {
  const { origin: _o, ...rest } = b;
  return { ...rest, ...patch };
}

function withText(b: Block, from: number, to: number, insert: Run[] | string): Block {
  if (b.type === "code") {
    const t = b.text ?? "";
    const ins = typeof insert === "string" ? insert : runsText(insert);
    return edit(b, { text: t.slice(0, from) + ins + t.slice(to) });
  }
  const ins = typeof insert === "string" ? [makeRun(insert, styleAt(b.runs, from).marks, styleAt(b.runs, from).href)] : insert;
  return edit(b, { runs: normalize([...sliceRuns(b.runs, 0, from), ...ins, ...sliceRuns(b.runs, to)]) });
}

// ---------------------------------------------------------------- edits

export interface Result {
  blocks: Block[];
  sel: Sel;
  /** The style the next typed character takes at the caret, when it isn't
   *  the run's before it: after a typed `**bold**` closes, typing goes on plain. */
  typing?: Pick<Run, "marks" | "href">;
}

/** Remove what lies between two positions; the first block keeps its type
 *  and takes the rest of the last one. A block between that is not text
 *  (a rule, a raw block) goes with the range. A range that ends at the very
 *  start of a block, as a triple-click or a drag to the next line leaves
 *  it, stops before that block: the block it ends on keeps its own type
 *  and words. Otherwise selecting a paragraph and pressing Delete turned
 *  the heading under it into the end of that paragraph, and a save merged
 *  two sections into one. Only the line break itself, from the end of one
 *  block to the start of the next, joins them. */
export function deleteRange(blocks: Block[], s: Sel): Result {
  const [a, end] = ordered(s);
  let z = end;
  const joinsOnly = z.b === a.b + 1 && a.o === blockLength(blocks[a.b]!);
  if (z.b > a.b && z.o === 0 && !joinsOnly && !(z.b === a.b + 1 && !isEditable(blocks[a.b]!))) z = { b: z.b - 1, o: blockLength(blocks[z.b - 1]!) };
  if (cmp(a, z) === 0) return { blocks, sel: caret(a) };
  const first = blocks[a.b]!;
  const last = blocks[z.b]!;
  if (a.b === z.b) {
    if (!isEditable(first)) return { blocks, sel: caret(a) };
    const next = blocks.slice();
    next[a.b] = withText(first, a.o, z.o, "");
    return { blocks: next, sel: caret(a) };
  }
  const tail: Run[] = isTextual(last) ? sliceRuns(last.runs, z.o) : last.type === "code" ? [{ text: (last.text ?? "").slice(z.o) }] : [];
  let merged: Block;
  if (isEditable(first)) merged = withText(first, a.o, blockLength(first), tail);
  else merged = isEditable(last) ? withText(last, 0, z.o, "") : para();
  const next = [...blocks.slice(0, a.b), merged, ...blocks.slice(z.b + 1)];
  return { blocks: next, sel: caret(isEditable(first) ? a : { b: a.b, o: 0 }) };
}

/** Type text at the selection, replacing it. */
export function insertText(blocks: Block[], s: Sel, text: string, style?: Pick<Run, "marks" | "href">): Result {
  const del = deleteRange(blocks, s);
  const p = del.sel.focus;
  const b = del.blocks[p.b];
  if (!b) return del;
  if (!isEditable(b)) {
    // Typing on a picked rule or raw block starts a paragraph after it.
    const next = del.blocks.slice();
    next.splice(p.b + 1, 0, para(text === "" ? [] : [{ text, ...(style?.marks?.length ? { marks: style.marks } : {}), ...(style?.href ? { href: style.href } : {}) }]));
    return { blocks: next, sel: caret({ b: p.b + 1, o: text.length }) };
  }
  const next = del.blocks.slice();
  if (b.type === "code") next[p.b] = withText(b, p.o, p.o, text);
  else next[p.b] = edit(b, { runs: insertIntoRuns(b.runs, p.o, text, style) });
  return { blocks: next, sel: caret({ b: p.b, o: p.o + text.length }) };
}

/** Return: split the block at the caret. A heading or quote continues as a
 *  paragraph, a list item as another item; Return on an empty item steps it
 *  out (one level, then out of the list), and in code it is a new line. */
export function splitBlock(blocks: Block[], s: Sel): Result {
  const del = deleteRange(blocks, s);
  const p = del.sel.focus;
  const b = del.blocks[p.b]!;
  if (b.type === "code") return insertText(del.blocks, del.sel, "\n");
  if (!isTextual(b)) {
    const next = del.blocks.slice();
    next.splice(p.b + 1, 0, para());
    return { blocks: next, sel: caret({ b: p.b + 1, o: 0 }) };
  }
  const len = blockLength(b);
  if (len === 0 && (b.type === "li" || b.type === "quote" || b.type === "h")) {
    const next = del.blocks.slice();
    next[p.b] = b.type === "li" && (b.level ?? 0) > 0 ? edit(b, { level: (b.level ?? 0) - 1 }) : { key: b.key, type: "p", runs: [] };
    return { blocks: next, sel: caret(p) };
  }
  const head = edit(b, { runs: sliceRuns(b.runs, 0, p.o) });
  const restRuns = sliceRuns(b.runs, p.o);
  let rest: Block;
  if (b.type === "li") rest = { key: newKey(), type: "li", runs: restRuns, level: b.level ?? 0, list: b.list ?? "bullet" };
  else if (b.type === "h" && p.o === 0) {
    // Return at the start of a heading opens a paragraph above it.
    const next = del.blocks.slice();
    next.splice(p.b, 0, para());
    return { blocks: next, sel: caret({ b: p.b + 1, o: 0 }) };
  } else rest = { key: newKey(), type: b.type === "h" || b.type === "quote" ? (p.o === len ? "p" : b.type) : "p", runs: restRuns, ...(b.type === "h" && p.o < len ? { level: b.level ?? 2 } : {}) };
  const next = del.blocks.slice();
  next.splice(p.b, 1, head, rest);
  return { blocks: next, sel: caret({ b: p.b + 1, o: 0 }) };
}

/** Backspace at the start of a block: a heading, quote or item becomes a
 *  paragraph first (an indented item steps out); a paragraph joins the
 *  block before it, or takes that block's place when it is a rule. */
export function joinBackward(blocks: Block[], at: number): Result {
  const b = blocks[at]!;
  if (b.type === "li" && (b.level ?? 0) > 0) {
    const next = blocks.slice();
    next[at] = edit(b, { level: (b.level ?? 0) - 1 });
    return { blocks: next, sel: caret({ b: at, o: 0 }) };
  }
  if (b.type === "h" || b.type === "li" || b.type === "quote") {
    const next = blocks.slice();
    next[at] = { key: b.key, type: "p", runs: b.runs };
    return { blocks: next, sel: caret({ b: at, o: 0 }) };
  }
  if (at === 0) return { blocks, sel: caret({ b: 0, o: 0 }) };
  const prev = blocks[at - 1]!;
  if (!isEditable(prev)) {
    // The rule or raw block before is picked, not deleted: a second
    // Backspace deletes it. An empty paragraph after it goes on the way.
    if (blockLength(b) === 0) {
      const next = blocks.slice();
      next.splice(at, 1);
      return { blocks: next, sel: caret({ b: at - 1, o: 0 }) };
    }
    return { blocks, sel: caret({ b: at - 1, o: 0 }) };
  }
  const o = blockLength(prev);
  return { blocks: deleteRange(blocks, { anchor: { b: at - 1, o }, focus: { b: at, o: 0 } }).blocks, sel: caret({ b: at - 1, o }) };
}

/** Delete at the end of a block: the next block joins this one. */
export function joinForward(blocks: Block[], at: number): Result {
  const b = blocks[at]!;
  const nextBlock = blocks[at + 1];
  if (!nextBlock) return { blocks, sel: caret({ b: at, o: blockLength(b) }) };
  if (!isEditable(nextBlock)) {
    // As Backspace: the block after is picked first, and an empty line goes.
    if (blockLength(b) === 0) {
      const next = blocks.slice();
      next.splice(at, 1);
      return { blocks: next, sel: caret({ b: at, o: 0 }) };
    }
    return { blocks, sel: caret({ b: at + 1, o: 0 }) };
  }
  const o = blockLength(b);
  return { blocks: deleteRange(blocks, { anchor: { b: at, o }, focus: { b: at + 1, o: 0 } }).blocks, sel: caret({ b: at, o }) };
}

/** Backspace or Delete on a picked rule or raw block: it goes, and the
 *  caret lands at the end of the line before it (Backspace) or the start of
 *  the line after (Delete), else wherever there is text. */
export function removeAtom(blocks: Block[], at: number, dir: -1 | 1): Result {
  const next = blocks.slice();
  next.splice(at, 1);
  if (next.length === 0) return { blocks: [para()], sel: caret({ b: 0, o: 0 }) };
  const before = at - 1;
  const after = Math.min(at, next.length - 1);
  const land = (b: number, end: boolean): Result => ({ blocks: next, sel: caret({ b, o: end ? blockLength(next[b]!) : 0 }) });
  if (dir === -1 && before >= 0 && isEditable(next[before]!)) return land(before, true);
  if (isEditable(next[after]!)) return land(after, false);
  if (before >= 0) return land(before, true);
  return land(after, false);
}

/** Whether a caret sits on a rule or raw block: the block is picked. */
export function picksAtom(blocks: Block[], s: Sel): boolean {
  const b = blocks[s.focus.b];
  return cmp(s.anchor, s.focus) === 0 && !!b && !isEditable(b);
}

// ---------------------------------------------------------------- marks and types

/** Each textual block the selection touches, with the span of it selected. */
function spans(blocks: Block[], s: Sel): { i: number; from: number; to: number }[] {
  const [a, z] = ordered(s);
  const out: { i: number; from: number; to: number }[] = [];
  for (let i = a.b; i <= z.b; i++) {
    const b = blocks[i]!;
    if (!isTextual(b)) continue;
    const from = i === a.b ? a.o : 0;
    const to = i === z.b ? z.o : blockLength(b);
    if (to > from) out.push({ i, from, to });
  }
  return out;
}

/** Whether every selected character carries the mark (or, for "link", a link). */
export function hasMark(blocks: Block[], s: Sel, mark: Mark | "link"): boolean {
  const parts = spans(blocks, s);
  if (parts.length === 0) {
    const p = s.focus;
    const b = blocks[p.b];
    if (!b || !isTextual(b)) return false;
    const st = styleAt(b.runs, p.o);
    return mark === "link" ? !!st.href : !!st.marks?.includes(mark);
  }
  return parts.every(({ i, from, to }) => sliceRuns(blocks[i]!.runs, from, to).every((r) => (mark === "link" ? !!r.href : !!r.marks?.includes(mark))));
}

export function linkAt(blocks: Block[], s: Sel): string | null {
  const [a] = ordered(s);
  const b = blocks[a.b];
  if (!b || !isTextual(b)) return null;
  const parts = spans(blocks, s);
  if (parts.length > 0) {
    const r = sliceRuns(blocks[parts[0]!.i]!.runs, parts[0]!.from, parts[0]!.to)[0];
    return r?.href ?? null;
  }
  return styleAt(b.runs, a.o).href ?? null;
}

function restyle(blocks: Block[], s: Sel, change: (r: Run) => Run): Block[] {
  const next = blocks.slice();
  for (const { i, from, to } of spans(blocks, s)) {
    const b = next[i]!;
    const mid = sliceRuns(b.runs, from, to).map(change);
    next[i] = edit(b, { runs: normalize([...sliceRuns(b.runs, 0, from), ...mid, ...sliceRuns(b.runs, to)]) });
  }
  return next;
}

export function toggleMark(blocks: Block[], s: Sel, mark: Mark): Block[] {
  const on = !hasMark(blocks, s, mark);
  return restyle(blocks, s, (r) => {
    const marks = new Set(r.marks ?? []);
    if (on) marks.add(mark);
    else marks.delete(mark);
    return makeRun(r.text, [...marks], r.href);
  });
}

/** Link the selection to `href`, or unlink it with null. A collapsed caret
 *  inside a link changes (or removes) the whole link. */
export function setLink(blocks: Block[], s: Sel, href: string | null): Result {
  let range = s;
  if (collapsed(s)) {
    const p = s.focus;
    const b = blocks[p.b];
    if (!b || !isTextual(b)) return { blocks, sel: s };
    const at = linkRange(b.runs, p.o);
    if (!at) return { blocks, sel: s };
    range = { anchor: { b: p.b, o: at[0] }, focus: { b: p.b, o: at[1] } };
  }
  const next = restyle(blocks, range, (r) => makeRun(r.text, r.marks, href ?? undefined));
  return { blocks: next, sel: range };
}

/** The extent of the link around an offset, if any. */
export function linkRange(runs: Run[], o: number): [number, number] | null {
  let at = 0;
  const bounds: { from: number; to: number; href?: string }[] = runs.map((r) => {
    const span = { from: at, to: at + r.text.length, ...(r.href ? { href: r.href } : {}) };
    at = span.to;
    return span;
  });
  const i = bounds.findIndex((x) => x.href && o >= x.from && o <= x.to);
  if (i < 0) return null;
  const href = bounds[i]!.href;
  let s = i;
  let e = i;
  while (s > 0 && bounds[s - 1]!.href === href) s--;
  while (e < bounds.length - 1 && bounds[e + 1]!.href === href) e++;
  return [bounds[s]!.from, bounds[e]!.to];
}

export type TurnInto = { type: "p" } | { type: "h"; level: number } | { type: "li"; list: "bullet" | "number" } | { type: "quote" } | { type: "code" };

/** What the first selected block is, in TurnInto's terms. */
export function blockKind(b: Block | undefined): string {
  if (!b) return "p";
  if (b.type === "h") return `h${b.level ?? 2}`;
  if (b.type === "li") return b.list === "number" ? "number" : "bullet";
  return b.type;
}

export function setType(blocks: Block[], s: Sel, to: TurnInto): Block[] {
  const [a, z] = ordered(s);
  const next = blocks.slice();
  for (let i = a.b; i <= z.b; i++) {
    const b = next[i]!;
    if (!isEditable(b)) continue;
    const runs = b.type === "code" ? [{ text: b.text ?? "" }] : b.runs;
    if (to.type === "code") next[i] = { key: b.key, type: "code", runs: [], text: runsText(runs) };
    else if (to.type === "h") next[i] = { key: b.key, type: "h", runs, level: to.level };
    else if (to.type === "li") next[i] = { key: b.key, type: "li", runs, list: to.list, level: b.type === "li" ? (b.level ?? 0) : 0 };
    else next[i] = { key: b.key, type: to.type, runs };
  }
  return next;
}

/** Tab and Shift-Tab on list items: one level in or out, never deeper than
 *  one past the item above. */
export function indent(blocks: Block[], s: Sel, by: 1 | -1): Block[] | null {
  const [a, z] = ordered(s);
  const next = blocks.slice();
  let changed = false;
  for (let i = a.b; i <= z.b; i++) {
    const b = next[i]!;
    if (b.type !== "li") continue;
    const level = b.level ?? 0;
    const above = next[i - 1];
    const max = above?.type === "li" ? (above.level ?? 0) + 1 : 0;
    const to = Math.max(0, Math.min(max, level + by));
    if (to !== level) {
      next[i] = edit(b, { level: to });
      changed = true;
    }
  }
  return changed ? next : null;
}

/** Blocks put in at the caret: the block there splits around them, and an
 *  empty paragraph is replaced by them. */
export function insertBlocks(blocks: Block[], s: Sel, add: Block[]): Result {
  if (add.length === 0) return { blocks, sel: s };
  const del = deleteRange(blocks, s);
  const p = del.sel.focus;
  const b = del.blocks[p.b]!;
  const lastAdded = add[add.length - 1]!;
  const endOf = (i: number, blk: Block): Sel => caret({ b: i, o: blockLength(blk) });
  // A single run of inline text pasted into a text block joins it.
  if (add.length === 1 && add[0]!.type === "p" && isTextual(b)) {
    const next = del.blocks.slice();
    const runs = add[0]!.runs;
    next[p.b] = edit(b, { runs: normalize([...sliceRuns(b.runs, 0, p.o), ...runs, ...sliceRuns(b.runs, p.o)]) });
    return { blocks: next, sel: caret({ b: p.b, o: p.o + runsText(runs).length }) };
  }
  const next = del.blocks.slice();
  if (isTextual(b) && blockLength(b) === 0) {
    next.splice(p.b, 1, ...add);
    return { blocks: next, sel: endOf(p.b + add.length - 1, lastAdded) };
  }
  if (!isTextual(b) || p.o === blockLength(b)) {
    next.splice(p.b + 1, 0, ...add);
    return { blocks: next, sel: endOf(p.b + add.length, lastAdded) };
  }
  if (p.o === 0) {
    next.splice(p.b, 0, ...add);
    return { blocks: next, sel: endOf(p.b + add.length - 1, lastAdded) };
  }
  const head = edit(b, { runs: sliceRuns(b.runs, 0, p.o) });
  const tail: Block = { ...edit(b, { runs: sliceRuns(b.runs, p.o) }), key: newKey() };
  next.splice(p.b, 1, head, ...add, tail);
  return { blocks: next, sel: endOf(p.b + add.length, lastAdded) };
}

// ---------------------------------------------------------------- typing shortcuts

/** Markdown typed at the start of a paragraph, turned into the block it
 *  names the moment its space is typed: `## `, `- `, `1. `, `> `, ``` ``` ```. */
const BLOCK_RULES: { re: RegExp; to: (m: RegExpExecArray) => TurnInto }[] = [
  { re: /^(#{1,4}) $/, to: (m) => ({ type: "h", level: Math.max(2, m[1]!.length) }) },
  { re: /^[-*+] $/, to: () => ({ type: "li", list: "bullet" }) },
  { re: /^1[.)] $/, to: () => ({ type: "li", list: "number" }) },
  { re: /^> $/, to: () => ({ type: "quote" }) },
  { re: /^```$/, to: () => ({ type: "code" }) },
];

/** After a keystroke: the block rule or inline rule the text before the
 *  caret completes, applied — or null. `---` on its own makes a rule. */
export function inputRule(blocks: Block[], p: Pos): Result | null {
  const b = blocks[p.b];
  if (!b) return null;
  if (b.type === "p") {
    const before = runsText(sliceRuns(b.runs, 0, p.o));
    if (before === "---" && blockLength(b) === 3) {
      const next = blocks.slice();
      const hr: Block = { key: newKey(), type: "hr", runs: [] };
      const after = para();
      next.splice(p.b, 1, hr, ...(next[p.b + 1] && isTextual(next[p.b + 1]!) ? [] : [after]));
      return { blocks: next, sel: caret({ b: p.b + 1, o: 0 }) };
    }
    for (const rule of BLOCK_RULES) {
      const m = rule.re.exec(before);
      if (!m) continue;
      const to = rule.to(m);
      const rest = sliceRuns(b.runs, p.o);
      const next = blocks.slice();
      next[p.b] = { ...b, runs: rest };
      const turned = setType(next, caret({ b: p.b, o: 0 }), to);
      return { blocks: turned, sel: caret({ b: p.b, o: 0 }) };
    }
  }
  if (!isTextual(b)) return null;
  return inlineRule(blocks, p);
}

/** `**bold**`, `*italic*`, `_italic_`, `` `code` `` and `[text](url)` typed
 *  in plain text, turned into the marks they spell when they close. */
function inlineRule(blocks: Block[], p: Pos): Result | null {
  const b = blocks[p.b]!;
  const before = runsText(sliceRuns(b.runs, 0, p.o));
  const rules: { re: RegExp; fence: number; mark?: Mark }[] = [
    { re: /\[([^\]\n]+)\]\(([^)\s]+)\)$/, fence: 0 },
    { re: /(?:^|[^*\\])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, fence: 2, mark: "strong" },
    { re: /(?:^|[^*\\])\*([^*\s](?:[^*]*[^*\s])?)\*$/, fence: 1, mark: "em" },
    { re: /(?:^|[^\w\\])_([^_\s](?:[^_]*[^_\s])?)_$/, fence: 1, mark: "em" },
    { re: /(?:^|[^`\\])`([^`]+)`$/, fence: 1, mark: "code" },
  ];
  for (const rule of rules) {
    const m = rule.re.exec(before);
    if (!m) continue;
    const text = m[1]!;
    const href = rule.fence === 0 ? m[2]! : undefined;
    // The match may begin with one character of context before the opener.
    const spelled = rule.fence === 0 ? m[0].length : text.length + 2 * rule.fence;
    const start = p.o - spelled;
    const style = styleAt(b.runs, start + 1);
    const marks = new Set(style.marks ?? []);
    if (rule.mark) marks.add(rule.mark);
    const run = makeRun(text, [...marks], href ?? style.href);
    const next = blocks.slice();
    next[p.b] = edit(b, { runs: normalize([...sliceRuns(b.runs, 0, start), run, ...sliceRuns(b.runs, p.o)]) });
    const typing = { ...(style.marks ? { marks: style.marks } : {}), ...(style.href ? { href: style.href } : {}) };
    return { blocks: next, sel: caret({ b: p.b, o: start + text.length }), typing };
  }
  return null;
}
