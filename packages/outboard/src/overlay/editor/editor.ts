// The editor's controller: one contenteditable root, the model
// beside it, and the rules between them. Typing inside a block is the
// browser's own (read back after each input); anything that changes
// structure — Return, Backspace across a block, a selection across blocks,
// a paste, a mark — is taken from the browser and applied to the model,
// and only the blocks it changed are redrawn. No framework touches the
// root, and the state the toolbar and menus need is sent at most once a
// frame.

import { type AssetUrl, domRange, KEY_ATTR, MENTION_ATTR, type Mentions, mentionsDrawn, offsetIn, pointIn, readCode, readRuns, renderBlock, setDomSelection } from "./dom.js";
import { activeMention } from "../mentions.js";
import { parseMarkdown, serializeMarkdown, serializeInline } from "./markdown.js";
import {
  type Block,
  blockKind,
  blockLength,
  blockText,
  caret,
  cmp,
  collapsed,
  deleteRange,
  hasMark,
  indent,
  inputRule,
  insertBlocks,
  insertText,
  isEditable,
  isTextual,
  joinBackward,
  joinForward,
  linkAt,
  picksAtom,
  removeAtom,
  type Mark,
  newKey,
  ordered,
  para,
  type Pos,
  type Result,
  type Sel,
  setLink,
  setType,
  sliceRuns,
  splitBlock,
  styleAt,
  toggleMark,
  type TurnInto,
} from "./model.js";
import { pastedBlocks } from "./paste.js";
import type { Run } from "./model.js";

export interface EditorState {
  focused: boolean;
  /** The selection's box, when text is selected (for the toolbar). */
  selRect: DOMRect | null;
  /** The caret's block box, when it sits in an empty paragraph (for the +). */
  emptyRect: DOMRect | null;
  /** The block under the pointer or caret, for the + on hover. */
  marks: Record<Mark | "link", boolean>;
  href: string | null;
  kind: string;
  /** `/query` typed in an empty paragraph: the block menu's filter. */
  slash: { query: string; rect: DOMRect } | null;
  /** `@query` before the caret, in a field that knows mentions: who it could be, and the caret's box. */
  at: { query: string; b: number; from: number; to: number; rect: DOMRect } | null;
  /** A picked button: which block, what it holds, and its box, for its bar. */
  button: { index: number; block: Block; rect: DOMRect } | null;
  /** A picked embed: one of the site's components, for its fields' bar. */
  embed: { index: number; block: Block; rect: DOMRect } | null;
  /** The caret's block, when it holds words, and its first line's height: for its type handle in the gutter. */
  block: { rect: DOMRect; line: number } | null;
}

export interface EditorOptions {
  blocks: Block[];
  onChange: (blocks: Block[]) => void;
  onState?: (s: EditorState) => void;
  /** Something to tell the person (pictures left out of a paste). */
  notice?: (message: string) => void;
  readOnly?: boolean;
  /** Where an image's asset is served, so an image block shows the image. */
  assetUrl?: AssetUrl;
  /** Handles drawn as chips, with `@` offering them. */
  mentions?: Mentions;
}

const MIME = "application/x-outboard-blocks";

interface Snapshot {
  blocks: Block[];
  sel: Sel | null;
}

export class Editor {
  readonly root: HTMLElement;
  private blocks: Block[];
  private drawn = new Map<string, { block: Block; el: HTMLElement; num: number }>();
  private opts: EditorOptions;
  /** The last input the browser announced: shortcuts follow typing only. */
  private lastType = "";
  private pickedEl: HTMLElement | null = null;
  /** The browser's selection reaches past what the model reads (a triple-click). */
  private trimmed = false;
  private undo: Snapshot[] = [];
  private redo: Snapshot[] = [];
  private typingSince = 0;
  private frame = 0;
  private lastSel: Sel | null = null;
  private menuOpen = false;
  /** The style the next character typed at `at` takes (Result.typing, or ⌘B with nothing selected). */
  private stored: { at: Pos; style: Pick<Run, "marks" | "href"> } | null = null;
  private off: (() => void)[] = [];
  private caretEl: HTMLElement | null = null;

  constructor(root: HTMLElement, opts: EditorOptions) {
    this.root = root;
    this.opts = opts;
    this.blocks = ensureEnds(opts.blocks);
    root.contentEditable = opts.readOnly ? "false" : "true";
    root.spellcheck = true;
    root.setAttribute("role", "textbox");
    root.setAttribute("aria-multiline", "true");
    root.classList.add("kb-root");
    this.draw();
    const on = <K extends keyof HTMLElementEventMap>(t: K, f: (e: HTMLElementEventMap[K]) => void) => {
      root.addEventListener(t, f as EventListener);
      this.off.push(() => root.removeEventListener(t, f as EventListener));
    };
    on("beforeinput", (e) => this.beforeInput(e as InputEvent));
    // Composition is read from each event, never kept as a flag: Chrome
    // sends no compositionend when the element under it is redrawn.
    on("input", (e) => this.afterInput(e as InputEvent));
    on("keydown", (e) => this.keydown(e));
    on("compositionstart", () => this.compositionStart());
    on("compositionend", () => {
      this.lastType = "insertText";
      this.afterInput();
    });
    on("paste", (e) => this.paste(e));
    on("copy", (e) => this.copy(e, false));
    on("cut", (e) => this.copy(e, true));
    on("drop", (e) => {
      if (e.dataTransfer?.files.length) e.preventDefault();
    });
    on("focus", () => this.emit());
    on("blur", () => this.emit());
    on("mousedown", (e) => this.mousedown(e));
    const doc = root.ownerDocument;
    const sel = () => this.emit();
    doc.addEventListener("selectionchange", sel);
    this.off.push(() => doc.removeEventListener("selectionchange", sel));
  }

  destroy(): void {
    for (const f of this.off) f();
    cancelAnimationFrame(this.frame);
  }

  get value(): Block[] {
    return this.blocks;
  }

  /** Replace the content from outside (a reload): history starts again. */
  setBlocks(blocks: Block[]): void {
    this.blocks = ensureEnds(blocks);
    this.undo = [];
    this.redo = [];
    this.stored = null;
    this.lastSel = null;
    this.draw();
  }

  /** Assets became known (the site's index loaded): images draw again. */
  setAssetUrl(assetUrl: AssetUrl | undefined): void {
    this.opts.assetUrl = assetUrl;
    for (const [key, d] of this.drawn) if (d.block.type === "raw" && d.block.label === "Image") this.drawn.set(key, { ...d, num: -1 });
    this.draw();
  }

  setReadOnly(readOnly: boolean): void {
    this.opts.readOnly = readOnly;
    this.root.contentEditable = readOnly ? "false" : "true";
  }

  /** The people and agents known changed: their chips draw again. */
  setMentions(mentions: Mentions | undefined): void {
    this.opts.mentions = mentions;
    const sel = this.selection();
    for (const [key, d] of this.drawn) this.drawn.set(key, { ...d, num: -1 });
    this.draw();
    if (sel) this.select(clamp(this.blocks, sel));
  }

  /** A pick from the `@` list: the typed `@que` becomes `@handle `. */
  mention(handle: string, at: { b: number; from: number; to: number }): void {
    const b = this.blocks[at.b];
    if (!b || !isTextual(b) || this.opts.readOnly) return;
    const after = blockText(b).slice(at.to);
    const text = `@${handle}${after.startsWith(" ") ? "" : " "}`;
    const r = insertText(this.blocks, { anchor: { b: at.b, o: at.from }, focus: { b: at.b, o: at.to } }, text, styleAt(b.runs, at.from));
    this.commit({ ...r, sel: caret({ b: at.b, o: at.from + handle.length + 2 }) });
  }

  setMenuOpen(open: boolean): void {
    this.menuOpen = open;
  }

  focus(atEnd = false): void {
    this.root.focus({ preventScroll: true });
    if (atEnd) {
      const last = this.blocks.length - 1;
      this.select(caret({ b: last, o: blockLength(this.blocks[last]!) }));
    }
  }

  // ------------------------------------------------------------ drawing

  /** Bring the root to the model: elements kept for unchanged blocks,
   *  replaced for changed ones, in order. */
  private draw(): void {
    const doc = this.root.ownerDocument;
    const keep = new Set<string>();
    let prev: Element | null = null;
    const counters: number[] = [];
    for (const b of this.blocks) {
      keep.add(b.key);
      let num = 1;
      if (b.type === "li") {
        const level = b.level ?? 0;
        counters.length = level + 1;
        if (b.list === "number") counters[level] = (counters[level] ?? 0) + 1;
        else counters[level] = 0;
        num = counters[level] ?? 1;
      } else counters.length = 0;
      const had = this.drawn.get(b.key);
      let el: HTMLElement;
      if (had && had.block === b && had.num === num && had.el.parentNode === this.root) el = had.el;
      else {
        el = renderBlock(doc, b, num, this.opts.assetUrl, this.opts.mentions);
        el.classList.toggle("is-empty", isTextual(b) && blockLength(b) === 0);
        if (had && had.el.parentNode === this.root) this.root.replaceChild(el, had.el);
        this.drawn.set(b.key, { block: b, el, num });
      }
      const want: ChildNode | null = prev ? prev.nextSibling : this.root.firstChild;
      if (want !== el) this.root.insertBefore(el, want);
      prev = el;
    }
    for (const [key, d] of this.drawn) {
      if (!keep.has(key)) {
        d.el.remove();
        this.drawn.delete(key);
      }
    }
    // Anything the browser left that is not the element we drew for a block.
    for (const child of Array.from(this.root.childNodes)) {
      const key = child.nodeType === 1 ? (child as Element).getAttribute(KEY_ATTR) : null;
      if (!key || this.drawn.get(key)?.el !== child) child.remove();
    }
  }

  private commit(r: Result, opts: { history?: "push" | "typing" | "none" } = {}): void {
    const mode = opts.history ?? "push";
    if (mode === "push") this.remember();
    else if (mode === "typing") this.typing();
    this.stored = r.typing ? { at: r.sel.focus, style: r.typing } : null;
    this.blocks = ensureEnds(r.blocks);
    this.draw();
    this.select(clamp(this.blocks, r.sel));
    this.opts.onChange(this.blocks);
  }

  private remember(): void {
    this.undo.push({ blocks: this.blocks, sel: this.lastSel });
    if (this.undo.length > 200) this.undo.shift();
    this.redo = [];
    this.typingSince = 0;
  }

  // ------------------------------------------------------------ selection

  private elIndex(el: Element | null): number {
    let n: Node | null = el;
    while (n && n.parentNode !== this.root) n = n.parentNode;
    if (!n) return -1;
    const key = (n as Element).getAttribute?.(KEY_ATTR);
    return key ? this.blocks.findIndex((b) => b.key === key) : -1;
  }

  private posOf(node: Node, offset: number): Pos | null {
    if (node === this.root) {
      const i = Math.min(offset, this.blocks.length - 1);
      return offset >= this.blocks.length ? { b: this.blocks.length - 1, o: blockLength(this.blocks[this.blocks.length - 1]!) } : { b: Math.max(0, i), o: 0 };
    }
    const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
    const b = this.elIndex(el);
    if (b < 0) return null;
    const blockEl = this.drawn.get(this.blocks[b]!.key)?.el;
    if (!blockEl) return null;
    if (!isEditable(this.blocks[b]!)) return { b, o: 0 };
    return { b, o: Math.min(offsetIn(blockEl, node, offset), blockLength(this.blocks[b]!)) };
  }

  /** The selection in the model's terms, or null outside the editor. */
  selection(): Sel | null {
    this.trimmed = false;
    const r = domRange(this.root);
    if (!r) return null;
    // A picked rule or raw block: the root's range around its element.
    if (r.sc === this.root && r.ec === this.root && r.eo === r.so + 1) {
      const b = this.blocks[r.so];
      if (b && !isEditable(b)) return caret({ b: r.so, o: 0 });
    }
    const s = this.posOf(r.sc, r.so);
    let e = this.posOf(r.ec, r.eo);
    if (!s || !e) return null;
    // A triple-click ends at the start of the next block, on its element:
    // the selection is the block it was made in, not a line break into the next.
    if (e.o === 0 && e.b > s.b && r.ec.nodeType === 1 && cmp(s, e) < 0) {
      const prev = this.blocks[e.b - 1]!;
      if (isEditable(prev)) {
        e = { b: e.b - 1, o: blockLength(prev) };
        this.trimmed = true;
      }
    }
    return r.backward ? { anchor: e, focus: s } : { anchor: s, focus: e };
  }

  private select(s: Sel): void {
    this.lastSel = s;
    if (picksAtom(this.blocks, s)) {
      // A picked rule or raw block is selected whole.
      const el = this.drawn.get(this.blocks[s.focus.b]!.key)!.el;
      const i = Array.prototype.indexOf.call(this.root.childNodes, el);
      setDomSelection(this.root, { node: this.root, offset: i }, { node: this.root, offset: i + 1 });
      el.scrollIntoView?.({ block: "nearest" });
      this.emit();
      return;
    }
    const point = (p: Pos) => {
      const b = this.blocks[p.b]!;
      const el = this.drawn.get(b.key)!.el;
      if (!isEditable(b)) {
        const i = Array.prototype.indexOf.call(this.root.childNodes, el);
        return { node: this.root as Node, offset: i };
      }
      return pointIn(el, p.o);
    };
    setDomSelection(this.root, point(s.anchor), point(s.focus));
    this.drawn.get(this.blocks[s.focus.b]!.key)?.el.scrollIntoView?.({ block: "nearest" });
    this.emit();
  }

  // ------------------------------------------------------------ input

  private beforeInput(e: InputEvent): void {
    if (this.opts.readOnly) return;
    const s = this.selection();
    if (!s) return;
    const t = e.inputType;
    this.lastType = t;
    // A triple-click's selection reaches into the next block in the DOM: the model types it.
    const multi = s.anchor.b !== s.focus.b || this.trimmed;
    const picked = picksAtom(this.blocks, s);
    const take = (r: Result | null, history: "push" | "typing" = "push") => {
      e.preventDefault();
      if (r) this.commit(r, { history });
    };
    switch (t) {
      case "insertParagraph":
        if (this.menuOpen) return e.preventDefault();
        return take(this.enter(s));
      case "insertLineBreak":
        if (picked) return take(splitBlock(this.blocks, s));
        return take(insertText(this.blocks, s, "\n"));
      case "deleteContentBackward":
      case "deleteWordBackward":
      case "deleteSoftLineBackward":
      case "deleteHardLineBackward":
        if (picked) return take(removeAtom(this.blocks, s.focus.b, -1));
        if (multi || this.touchesAtom(s)) return take(deleteRange(this.blocks, s));
        if (collapsed(s) && s.focus.o === 0) return take(joinBackward(this.blocks, s.focus.b));
        return this.typing();
      case "deleteContentForward":
      case "deleteWordForward":
      case "deleteSoftLineForward":
      case "deleteHardLineForward":
        if (picked) return take(removeAtom(this.blocks, s.focus.b, 1));
        if (multi || this.touchesAtom(s)) return take(deleteRange(this.blocks, s));
        if (collapsed(s) && s.focus.o === blockLength(this.blocks[s.focus.b]!)) return take(joinForward(this.blocks, s.focus.b));
        return this.typing();
      case "deleteByCut":
      case "deleteContent":
        if (picked) return take(removeAtom(this.blocks, s.focus.b, -1));
        if (multi || this.touchesAtom(s)) return take(deleteRange(this.blocks, s));
        return this.typing();
      case "formatBold":
        return take({ blocks: toggleMark(this.blocks, s, "strong"), sel: s });
      case "formatItalic":
        return take({ blocks: toggleMark(this.blocks, s, "em"), sel: s });
      case "formatUnderline":
      case "formatStrikeThrough":
      case "formatFontColor":
      case "formatBackColor":
      case "formatJustifyLeft":
      case "formatJustifyCenter":
      case "formatJustifyRight":
      case "formatIndent":
      case "formatOutdent":
        return e.preventDefault();
      case "historyUndo":
        e.preventDefault();
        return this.history(-1);
      case "historyRedo":
        e.preventDefault();
        return this.history(1);
      case "insertFromPaste":
      case "insertFromDrop":
      case "insertFromYank":
        // The paste event handles these; anything left is refused.
        return e.preventDefault();
      case "insertText":
      case "insertReplacementText":
      case "insertCompositionText":
        if (multi || this.touchesAtom(s)) {
          if (t === "insertCompositionText") return;
          return take(insertText(this.blocks, s, e.data ?? ""));
        }
        // The first character after a mark closes (or ⌘B on a caret) takes the stored style.
        if (t === "insertText" && this.stored && collapsed(s) && cmp(this.stored.at, s.focus) === 0 && e.data) {
          const style = this.stored.style;
          return take(insertText(this.blocks, s, e.data, style), "typing");
        }
        return this.typing();
      default:
        return this.typing();
    }
  }

  /** Whether a selection begins or ends on a rule or raw block. */
  private touchesAtom(s: Sel): boolean {
    const [a, z] = ordered(s);
    if (cmp(a, z) === 0) return !isEditable(this.blocks[a.b]!);
    return !isEditable(this.blocks[a.b]!) || !isEditable(this.blocks[z.b]!);
  }

  private typing(): void {
    // Typing coalesces into one undo step per burst.
    const now = Date.now();
    if (now - this.typingSince > 1000) {
      this.undo.push({ blocks: this.blocks, sel: this.lastSel });
      if (this.undo.length > 200) this.undo.shift();
      this.redo = [];
    }
    this.typingSince = now;
  }

  private enter(s: Sel): Result {
    const p = ordered(s)[1];
    const b = this.blocks[p.b]!;
    // Return on an empty last line leaves a code block.
    if (b.type === "code" && collapsed(s) && p.o === blockLength(b) && (b.text ?? "").endsWith("\n")) {
      const next = this.blocks.slice();
      next[p.b] = { key: b.key, type: "code", runs: [], text: (b.text ?? "").slice(0, -1), ...(b.lang ? { lang: b.lang } : {}) };
      next.splice(p.b + 1, 0, para());
      return { blocks: next, sel: caret({ b: p.b + 1, o: 0 }) };
    }
    return splitBlock(this.blocks, s);
  }

  /** After the browser typed: read the block it typed into, then apply any
   *  shortcut the typing completed. */
  private afterInput(e?: InputEvent): void {
    if (e?.isComposing) return;
    const s = this.selection();
    // The browser changed the structure itself (it does on some keyboards):
    // read every block back.
    const kids = Array.from(this.root.children);
    const ours = kids.length === this.blocks.length && kids.every((k, i) => k.getAttribute(KEY_ATTR) === this.blocks[i]!.key);
    if (!ours) {
      this.blocks = ensureEnds(this.readAll());
      this.drawn.clear();
      this.root.textContent = "";
      this.draw();
      if (s) this.select(clamp(this.blocks, s));
      this.opts.onChange(this.blocks);
      return;
    }
    if (!s) return;
    const i = s.focus.b;
    const b = this.blocks[i]!;
    const el = this.drawn.get(b.key)!.el;
    const next = this.blocks.slice();
    let changed: Block;
    if (b.type === "code") changed = { ...stripOrigin(b), text: readCode(el) };
    else if (isTextual(b)) changed = { ...stripOrigin(b), runs: readRuns(el) };
    else return;
    next[i] = changed;
    this.blocks = next;
    this.drawn.set(b.key, { block: changed, el, num: this.drawn.get(b.key)!.num });
    el.classList.toggle("is-empty", isTextual(changed) && blockLength(changed) === 0);
    // The browser may have nested its own elements: tidy the block once it no longer matches what we draw.
    const pos = this.selection() ?? s;
    // Shortcuts complete as they are typed, never as text is deleted down to one.
    const typed = this.lastType === "insertText" || this.lastType === "insertCompositionText" || this.lastType === "insertReplacementText";
    const rule = typed && isTextual(changed) && collapsed(pos) ? inputRule(this.blocks, pos.focus) : null;
    if (rule) {
      this.commit(rule, { history: "push" });
      return;
    }
    if (needsTidy(el) || (this.opts.mentions && isTextual(changed) && !mentionsDrawn(el, changed.runs, this.opts.mentions))) {
      // Drawn again in place: the entry stays, so the old element is replaced, not left beside it.
      this.drawn.set(b.key, { block: changed, el, num: -1 });
      this.draw();
      this.select(clamp(this.blocks, pos));
    }
    this.opts.onChange(this.blocks);
    this.emit();
  }

  /** Every element of the root read as a block, by its tag — for when the
   *  browser made elements of its own. */
  private readAll(): Block[] {
    const out: Block[] = [];
    for (const el of Array.from(this.root.children)) {
      const key = el.getAttribute(KEY_ATTR);
      const known = key ? this.blocks.find((b) => b.key === key) : undefined;
      // A block the browser left as it was keeps its object, origin and all,
      // so the units nobody touched are written back as they were read.
      const fresh = (base: Block): Block => {
        if (!known || out.some((o) => o.key === known.key)) return base;
        const same = base.type === known.type && (base.level ?? 0) === (known.level ?? 0) && base.list === known.list && (base.text ?? "") === (known.text ?? "") && JSON.stringify(base.runs) === JSON.stringify(known.runs);
        return same ? known : { ...base, key: known.key };
      };
      if (known && !isEditable(known)) {
        out.push(known);
        continue;
      }
      const tag = el.tagName;
      if (tag === "PRE") out.push(fresh({ key: newKey(), type: "code", runs: [], text: readCode(el), ...(known?.lang ? { lang: known.lang } : {}) }));
      else if (/^H[1-6]$/.test(tag)) out.push(fresh({ key: newKey(), type: "h", level: Number(tag[1]), runs: readRuns(el) }));
      else if (tag === "BLOCKQUOTE") out.push(fresh({ key: newKey(), type: "quote", runs: readRuns(el) }));
      else if (known?.type === "li") out.push(fresh({ key: newKey(), type: "li", list: known.list ?? "bullet", level: known.level ?? 0, runs: readRuns(el) }));
      else out.push(fresh({ key: newKey(), type: known?.type === "h" ? "h" : "p", ...(known?.type === "h" ? { level: known.level ?? 2 } : {}), runs: readRuns(el) }));
    }
    return out.length > 0 ? out : [para()];
  }

  private keydown(e: KeyboardEvent): void {
    if (this.opts.readOnly || e.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === "z") {
      e.preventDefault();
      return this.history(e.shiftKey ? 1 : -1);
    }
    if (mod && key === "y") {
      e.preventDefault();
      return this.history(1);
    }
    const s = this.selection();
    if (!s) return;
    if (mod && !e.shiftKey && !e.altKey && (key === "b" || key === "i")) {
      e.preventDefault();
      return this.toggle(key === "b" ? "strong" : "em");
    }
    if (mod && e.altKey && /^[0-4]$/.test(e.key)) {
      e.preventDefault();
      const n = Number(e.key);
      return this.turnInto(n === 0 ? { type: "p" } : { type: "h", level: Math.max(2, n) });
    }
    if (e.key === "Tab" && !mod) {
      const r = indent(this.blocks, s, e.shiftKey ? -1 : 1);
      if (r) {
        e.preventDefault();
        this.commit({ blocks: r, sel: s });
      } else if (this.blocks[s.focus.b]!.type === "li") e.preventDefault();
      return;
    }
    // Arrow onto a rule or raw block from text: select the block whole.
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.shiftKey && collapsed(s)) {
      const dir = e.key === "ArrowDown" ? 1 : -1;
      const b = this.blocks[s.focus.b]!;
      const atEdge = dir === 1 ? s.focus.o === blockLength(b) : s.focus.o === 0;
      const target = this.blocks[s.focus.b + dir];
      if (target && !isEditable(target) && (atEdge || !isEditable(b))) {
        e.preventDefault();
        let i = s.focus.b + dir;
        while (this.blocks[i] && !isEditable(this.blocks[i]!)) i += dir;
        const land = this.blocks[i];
        if (land) this.select(caret({ b: i, o: dir === 1 ? 0 : blockLength(land) }));
      }
    }
  }

  private mousedown(e: MouseEvent): void {
    // A click on a rule or raw block puts the caret after it.
    const t = e.target as Element;
    const i = this.elIndex(t);
    if (i < 0) return;
    const b = this.blocks[i]!;
    if (isEditable(b)) return;
    // A click on a rule or raw block picks it.
    e.preventDefault();
    this.root.focus({ preventScroll: true });
    this.select(caret({ b: i, o: 0 }));
  }

  /** Composition can't be refused: what it would replace goes first, so the
   *  browser never rebuilds blocks itself. A picked rule or raw block gets a
   *  line after it to compose on; a selection across blocks is deleted. */
  private compositionStart(): void {
    if (this.opts.readOnly) return;
    const s = this.selection();
    if (!s) return;
    if (picksAtom(this.blocks, s)) this.commit(splitBlock(this.blocks, s));
    else if (s.anchor.b !== s.focus.b || this.touchesAtom(s)) this.commit(deleteRange(this.blocks, s));
  }

  private history(dir: -1 | 1): void {
    const from = dir === -1 ? this.undo : this.redo;
    const to = dir === -1 ? this.redo : this.undo;
    const snap = from.pop();
    if (!snap) return;
    to.push({ blocks: this.blocks, sel: this.selection() ?? this.lastSel });
    this.blocks = snap.blocks;
    this.typingSince = 0;
    this.draw();
    if (snap.sel) this.select(clamp(this.blocks, snap.sel));
    this.opts.onChange(this.blocks);
  }

  // ------------------------------------------------------------ clipboard

  private paste(e: ClipboardEvent): void {
    if (this.opts.readOnly) return;
    const s = this.selection();
    const data = e.clipboardData;
    if (!s || !data) return;
    e.preventDefault();
    const here = this.blocks[ordered(s)[0].b]!;
    const plain = data.getData("text/plain");
    if (here.type === "code") return this.commit(insertText(this.blocks, s, plain.replace(/\r\n?/g, "\n")));
    const own = data.getData(MIME);
    let blocks: Block[] | null = null;
    if (own) {
      try {
        blocks = validBlocks(JSON.parse(own));
      } catch {
        blocks = null;
      }
    }
    if (!blocks) {
      const got = pastedBlocks(data.getData("text/html"), plain, this.root.ownerDocument);
      blocks = got.blocks;
      if (got.images > 0) this.opts.notice?.(`${got.images} ${got.images === 1 ? "picture was" : "pictures were"} left out. Pictures in the editor are coming next.`);
    }
    if (blocks.length === 0) return;
    if (blocks.length === 1 && blocks[0]!.type === "p" && isTextual(here)) {
      const r = insertBlocks(this.blocks, s, blocks);
      return this.commit(r);
    }
    this.commit(insertBlocks(this.blocks, s, blocks));
  }

  private copy(e: ClipboardEvent, cut: boolean): void {
    const s = this.selection();
    if (!s || collapsed(s) || !e.clipboardData) return;
    const slice = sliceBlocks(this.blocks, s);
    e.preventDefault();
    e.clipboardData.setData("text/plain", serializeMarkdown(slice).trimEnd());
    e.clipboardData.setData("text/html", blocksHtml(slice));
    e.clipboardData.setData(MIME, JSON.stringify(slice));
    if (cut && !this.opts.readOnly) this.commit(deleteRange(this.blocks, s));
  }

  // ------------------------------------------------------------ commands (toolbar, menus)

  toggle(mark: Mark): void {
    const s = this.selection() ?? this.lastSel;
    if (!s) return;
    if (collapsed(s)) {
      // Nothing selected: what's typed next is (or isn't) in the mark.
      const b = this.blocks[s.focus.b]!;
      if (!isTextual(b)) return;
      const cur = this.stored && cmp(this.stored.at, s.focus) === 0 ? this.stored.style : styleAt(b.runs, s.focus.o);
      const marks = new Set(cur.marks ?? []);
      if (marks.has(mark)) marks.delete(mark);
      else marks.add(mark);
      this.stored = { at: s.focus, style: { marks: [...marks], ...(cur.href ? { href: cur.href } : {}) } };
      this.emit();
      return;
    }
    this.commit({ blocks: toggleMark(this.blocks, s, mark), sel: s });
  }

  link(href: string | null, sel?: Sel): void {
    const s = sel ?? this.selection() ?? this.lastSel;
    if (!s) return;
    this.commit(setLink(this.blocks, s, href));
  }

  turnInto(to: TurnInto, sel?: Sel): void {
    const s = sel ?? this.selection() ?? this.lastSel;
    if (!s) return;
    this.commit({ blocks: setType(this.blocks, s, to), sel: s });
  }

  /** From the block menu: the `/query` typed (if any) goes, and the block
   *  at the caret becomes `to` — or a rule goes in after it. */
  insert(to: TurnInto | { type: "hr" } | { type: "button" } | { type: "embed"; component: string; props: Record<string, unknown> }, sel?: Sel): void {
    const s = sel ?? this.selection() ?? this.lastSel;
    if (!s) return;
    let blocks = this.blocks;
    const p = s.focus;
    const b = blocks[p.b]!;
    let at = p;
    if (isTextual(b) && /^\/\S*$/.test(blockText(b))) {
      blocks = blocks.slice();
      blocks[p.b] = { ...stripOrigin(b), runs: [] };
      at = { b: p.b, o: 0 };
    }
    if (to.type === "hr") {
      const r = insertBlocks(blocks, caret(at), [{ key: newKey(), type: "hr", runs: [] }, para()]);
      return this.commit(r);
    }
    if (to.type === "button" || to.type === "embed") {
      // In place of an empty line, else after the line; picked, so its bar opens.
      const empty = isTextual(blocks[at.b]!) && blockLength(blocks[at.b]!) === 0;
      const button: Block = to.type === "embed" ? { key: newKey(), type: "embed", runs: [], component: to.component, props: { ...to.props } } : { key: newKey(), type: "button", runs: [], text: "", target: "", intent: "primary-convert" };
      blocks = blocks.slice();
      const i = empty ? at.b : at.b + 1;
      blocks.splice(i, empty ? 1 : 0, button, para());
      return this.commit({ blocks, sel: caret({ b: i, o: 0 }) });
    }
    const target = blocks[at.b]!;
    if (isTextual(target) && blockLength(target) > 0 && at.o === blockLength(target)) {
      // A non-empty block: the new kind opens on a line of its own below.
      blocks = blocks.slice();
      blocks.splice(at.b + 1, 0, para());
      at = { b: at.b + 1, o: 0 };
    }
    this.commit({ blocks: setType(blocks, caret(at), to), sel: caret(at) });
  }

  /** A button's label, link or style, from its bar. The selection
   *  stays where it is — on the bar's field — and typing in it coalesces
   *  into one undo step, as typing in the text does. */
  updateButton(index: number, patch: Partial<Pick<Block, "text" | "target" | "intent">>): void {
    const b = this.blocks[index];
    if (!b || b.type !== "button" || this.opts.readOnly) return;
    this.typing();
    this.blocks = this.blocks.slice();
    this.blocks[index] = { ...stripOrigin(b), ...patch };
    this.draw();
    const el = this.drawn.get(this.blocks[index]!.key)?.el;
    if (el && this.pickedEl && !this.pickedEl.isConnected) {
      el.classList.add("is-picked");
      this.pickedEl = el;
    }
    this.opts.onChange(this.blocks);
  }

  /** An embed's props, from its fields' bar, as a button's are from its bar. */
  updateEmbed(index: number, props: Record<string, unknown>): void {
    const b = this.blocks[index];
    if (!b || b.type !== "embed" || this.opts.readOnly) return;
    this.typing();
    this.blocks = this.blocks.slice();
    this.blocks[index] = { ...stripOrigin(b), props };
    this.draw();
    const el = this.drawn.get(this.blocks[index]!.key)?.el;
    if (el && this.pickedEl && !this.pickedEl.isConnected) {
      el.classList.add("is-picked");
      this.pickedEl = el;
    }
    this.opts.onChange(this.blocks);
  }

  /** The caret block for the + button: put the caret there first. */
  focusBlock(i: number): void {
    this.root.focus({ preventScroll: true });
    this.select(caret({ b: i, o: blockLength(this.blocks[i]!) }));
  }

  /** Re-place the selection the toolbar's link field took focus from. */
  restore(sel: Sel | null): void {
    if (!sel) return;
    this.root.focus({ preventScroll: true });
    this.select(clamp(this.blocks, sel));
  }

  get savedSelection(): Sel | null {
    return this.lastSel;
  }

  // ------------------------------------------------------------ state for the chrome

  private emit(): void {
    if (!this.opts.onState || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.opts.onState?.(this.state());
    });
  }

  state(): EditorState {
    const doc = this.root.ownerDocument;
    const shadow = this.root.getRootNode() as ShadowRoot | Document;
    const focused = shadow.activeElement === this.root || doc.activeElement === this.root || this.root.contains(shadow.activeElement);
    const s = focused ? this.selection() : null;
    if (s) this.lastSel = s;
    // The caret's line, for its hint ("Type / for blocks") when it is empty.
    const caretEl = s && collapsed(s) ? (this.drawn.get(this.blocks[s.focus.b]!.key)?.el ?? null) : null;
    if (this.caretEl !== caretEl) {
      this.caretEl?.classList.remove("is-caret");
      caretEl?.classList.add("is-caret");
      this.caretEl = caretEl;
    }
    // A picked rule or raw block shows it is picked.
    const pickedEl = s && picksAtom(this.blocks, s) ? (this.drawn.get(this.blocks[s.focus.b]!.key)?.el ?? null) : null;
    if (this.pickedEl !== pickedEl) {
      this.pickedEl?.classList.remove("is-picked");
      pickedEl?.classList.add("is-picked");
      this.pickedEl = pickedEl;
    }
    const none = { strong: false, em: false, code: false, link: false };
    if (!s) return { focused, selRect: null, emptyRect: null, marks: none, href: null, kind: "p", slash: null, at: null, button: null, embed: null, block: null };
    const picked = pickedEl && this.blocks[s.focus.b]!.type === "button" ? { index: s.focus.b, block: this.blocks[s.focus.b]!, rect: pickedEl.getBoundingClientRect() } : null;
    const embed = pickedEl && this.blocks[s.focus.b]!.type === "embed" ? { index: s.focus.b, block: this.blocks[s.focus.b]!, rect: pickedEl.getBoundingClientRect() } : null;
    const b = this.blocks[s.focus.b]!;
    const marks = { strong: hasMark(this.blocks, s, "strong"), em: hasMark(this.blocks, s, "em"), code: hasMark(this.blocks, s, "code"), link: hasMark(this.blocks, s, "link") };
    let selRect: DOMRect | null = null;
    const r = domRange(this.root);
    if (r && !collapsed(s)) {
      const range = doc.createRange();
      try {
        range.setStart(r.sc, r.so);
        range.setEnd(r.ec, r.eo);
        selRect = range.getBoundingClientRect();
      } catch {
        selRect = null;
      }
    }
    const el = this.drawn.get(b.key)?.el;
    const text = blockText(b);
    const emptyRect = b.type === "p" && text === "" && el ? el.getBoundingClientRect() : null;
    const slash = b.type === "p" && /^\/\S*$/.test(text) && el ? { query: text.slice(1), rect: el.getBoundingClientRect() } : null;
    let at: EditorState["at"] = null;
    if (this.opts.mentions && collapsed(s) && isTextual(b) && r && !hasMark(this.blocks, s, "code")) {
      const m = activeMention(text, s.focus.o);
      if (m) {
        const range = doc.createRange();
        try {
          range.setStart(r.sc, r.so);
          let rect = range.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0 && el) rect = el.getBoundingClientRect();
          at = { query: m.query, b: s.focus.b, from: m.start, to: s.focus.o, rect };
        } catch {
          at = null;
        }
      }
    }
    // A link under a collapsed caret shows its address in the toolbar.
    const href = linkAt(this.blocks, s);
    if (!selRect && href && el && r) {
      const range = doc.createRange();
      try {
        range.setStart(r.sc, r.so);
        selRect = range.getBoundingClientRect();
        if (selRect.width === 0 && selRect.height === 0) selRect = el.getBoundingClientRect();
      } catch {
        selRect = null;
      }
    }
    let block: EditorState["block"] = null;
    if (el && !emptyRect && !slash && isEditable(b)) {
      const lh = parseFloat(getComputedStyle(el).lineHeight);
      const rect = el.getBoundingClientRect();
      block = { rect, line: Number.isFinite(lh) ? Math.min(lh, rect.height) : Math.min(24, rect.height) };
    }
    return { focused, selRect, emptyRect, marks, href, kind: blockKind(b), slash, at, button: picked, embed, block };
  }
}

// ---------------------------------------------------------------- helpers

function stripOrigin(b: Block): Block {
  const { origin: _o, ...rest } = b;
  return rest;
}

const TYPES = new Set(["p", "h", "li", "quote", "code", "hr", "button", "embed"]);
const INTENTS = new Set(["primary-convert", "secondary", "learn", "contact"]);
const MARKS = new Set(["strong", "em", "code"]);
/** Another page can put our type on the clipboard: only well-formed blocks
 *  come in, with safe links, and nothing raw. */
function validBlocks(data: unknown): Block[] | null {
  if (!Array.isArray(data)) return null;
  const out: Block[] = [];
  for (const d of data as Record<string, unknown>[]) {
    if (!d || typeof d !== "object" || !TYPES.has(d.type as string)) continue;
    const runs: Run[] = [];
    if (Array.isArray(d.runs))
      for (const r of d.runs as Record<string, unknown>[]) {
        if (!r || typeof r.text !== "string") continue;
        const marks = Array.isArray(r.marks) ? (r.marks as unknown[]).filter((m): m is Mark => MARKS.has(m as string)) : [];
        const href = typeof r.href === "string" && safeHref(r.href) ? r.href : undefined;
        runs.push({ text: r.text, ...(marks.length ? { marks } : {}), ...(href ? { href } : {}) });
      }
    const b: Block = { key: newKey(), type: d.type as Block["type"], runs };
    if (b.type === "h") b.level = Math.min(6, Math.max(1, Number(d.level) || 2));
    if (b.type === "li") {
      b.level = Math.min(8, Math.max(0, Number(d.level) || 0));
      b.list = d.list === "number" ? "number" : "bullet";
    }
    if (b.type === "button") {
      b.text = typeof d.text === "string" ? d.text.slice(0, 200) : "";
      b.target = typeof d.target === "string" && safeHref(d.target) ? d.target : "";
      b.intent = INTENTS.has(d.intent as string) ? (d.intent as Block["intent"]) : "primary-convert";
    }
    if (b.type === "embed") {
      // Plain JSON only, as the Markdown holds it.
      if (typeof d.component !== "string" || !/^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(d.component)) continue;
      b.component = d.component;
      try {
        const props = JSON.parse(JSON.stringify(d.props ?? {})) as unknown;
        b.props = props && typeof props === "object" && !Array.isArray(props) ? (props as Record<string, unknown>) : {};
      } catch {
        b.props = {};
      }
    }
    if (b.type === "code") {
      b.text = typeof d.text === "string" ? d.text : "";
      if (typeof d.lang === "string" && /^[\w+#.-]{1,32}$/.test(d.lang)) b.lang = d.lang;
    }
    out.push(b);
  }
  return out.length > 0 ? out : null;
}

const safeHref = (href: string): boolean => /^(https?:|mailto:|tel:|\/|#|(page|route|asset|intent)\.)/i.test(href) || !/^[a-z][a-z0-9+.-]*:/i.test(href);

/** The editor never ends on a rule or raw block, and is never empty: there
 *  is always a line to type on. */
function ensureEnds(blocks: Block[]): Block[] {
  if (blocks.length === 0) return [para()];
  const last = blocks[blocks.length - 1]!;
  return isEditable(last) ? blocks : [...blocks, para()];
}

function clamp(blocks: Block[], s: Sel): Sel {
  const fix = (p: Pos): Pos => {
    const b = Math.max(0, Math.min(p.b, blocks.length - 1));
    return { b, o: Math.max(0, Math.min(p.o, blockLength(blocks[b]!))) };
  };
  return { anchor: fix(s.anchor), focus: fix(s.focus) };
}

/** Whether the browser left elements in a block that we would not draw. */
function needsTidy(el: Element): boolean {
  for (const n of Array.from(el.querySelectorAll("*"))) {
    const t = n.tagName;
    if (t === "SPAN" && n.hasAttribute(MENTION_ATTR) && !n.hasAttribute("style")) continue;
    if (t === "SPAN" || t === "FONT" || t === "DIV" || t === "P" || t === "B" || t === "I" || n.hasAttribute("style")) return true;
  }
  return false;
}

/** The selected part of the document, as blocks. */
export function sliceBlocks(blocks: Block[], s: Sel): Block[] {
  const [a, z] = ordered(s);
  const out: Block[] = [];
  for (let i = a.b; i <= z.b; i++) {
    const b = stripOrigin(blocks[i]!);
    const from = i === a.b ? a.o : 0;
    const to = i === z.b ? z.o : blockLength(b);
    if (isTextual(b)) out.push({ ...b, runs: sliceRuns(b.runs, from, to) });
    else if (b.type === "code") out.push({ ...b, text: (b.text ?? "").slice(from, to) });
    else out.push(b);
  }
  // A selection inside one block copies as text alone.
  if (out.length === 1 && isTextual(out[0]!)) return [{ ...out[0]!, type: "p", key: out[0]!.key }].map(({ level: _l, list: _li, ...b }) => b as Block);
  return out;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function runsHtml(b: Block): string {
  return b.runs
    .map((r) => {
      let s = esc(r.text).replace(/\n/g, "<br>");
      if (r.marks?.includes("code")) s = `<code>${s}</code>`;
      if (r.marks?.includes("em")) s = `<em>${s}</em>`;
      if (r.marks?.includes("strong")) s = `<strong>${s}</strong>`;
      if (r.href) s = `<a href="${esc(r.href)}">${s}</a>`;
      return s;
    })
    .join("");
}

/** Blocks as plain semantic HTML, for pasting into other apps. */
export function blocksHtml(blocks: Block[]): string {
  const out: string[] = [];
  const open: string[] = [];
  const closeTo = (depth: number) => {
    while (open.length > depth) out.push(`</${open.pop()}>`);
  };
  for (const b of blocks) {
    if (b.type === "li") {
      const tag = b.list === "number" ? "ol" : "ul";
      const level = b.level ?? 0;
      closeTo(level + 1);
      if (open.length === level + 1 && open[level] !== tag) closeTo(level);
      while (open.length < level + 1) {
        out.push(`<${tag}>`);
        open.push(tag);
      }
      out.push(`<li>${runsHtml(b)}</li>`);
      continue;
    }
    closeTo(0);
    if (b.type === "h") out.push(`<h${b.level ?? 2}>${runsHtml(b)}</h${b.level ?? 2}>`);
    else if (b.type === "quote") out.push(`<blockquote>${runsHtml(b)}</blockquote>`);
    else if (b.type === "code") out.push(`<pre><code>${esc(b.text ?? "")}</code></pre>`);
    else if (b.type === "hr") out.push("<hr>");
    else if (b.type === "raw") out.push(`<pre>${esc(b.text ?? "")}</pre>`);
    else if (b.type === "button") out.push(`<p><a href="${esc(b.target ?? "")}">${esc(b.text ?? "")}</a></p>`);
    else if (b.type === "embed") out.push(`<p>${esc(b.component ?? "")}</p>`);
    else out.push(`<p>${runsHtml(b)}</p>`);
  }
  closeTo(0);
  return out.join("");
}

export { parseMarkdown, serializeMarkdown, serializeInline };
