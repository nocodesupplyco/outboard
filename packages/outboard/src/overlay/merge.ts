// Two people's edits to one entry, put together. A save names the
// version it started from; when a teammate saved first, the content editor
// merges here instead of refusing: each field, and a body paragraph by
// paragraph, takes whichever side changed it. Only a part both changed, to
// different words, is a conflict, and then nothing merges.

import type { EntryDoc, EntryField } from "../server/types.js";

export type Merged = { doc: EntryDoc } | { conflicts: string[] };

/** `mine` and `theirs`, both edited from `base`, as one; or the parts both changed differently. */
export function mergeDocs(base: EntryDoc, mine: EntryDoc, theirs: EntryDoc): Merged {
  if (base.kind !== mine.kind || base.kind !== theirs.kind) return { conflicts: ["The whole entry"] };
  const conflicts: string[] = [];
  const pick = <T>(label: string, b: T, m: T, t: T): T => {
    const [sb, sm, st] = [JSON.stringify(b), JSON.stringify(m), JSON.stringify(t)];
    if (sm === sb || sm === st) return t;
    if (st === sb) return m;
    conflicts.push(label);
    return m;
  };
  const body = (b: string, m: string, t: string): string => {
    const r = mergeText(b, m, t);
    if ("text" in r) return r.text;
    conflicts.push(...r.conflicts);
    return m;
  };
  let doc: EntryDoc;
  switch (mine.kind) {
    case "page": {
      const b = base as typeof mine;
      const t = theirs as typeof mine;
      doc = {
        ...t,
        title: pick("The title", b.title, mine.title, t.title),
        description: pick("The description", b.description, mine.description, t.description),
        body: body(b.body, mine.body, t.body),
        unsupported: t.unsupported,
      };
      for (const k of ["path", "seoTitle", "image"] as const) {
        const v = pick(k === "path" ? "The page's address" : k === "seoTitle" ? "The search title" : "The share image", b[k], mine[k], t[k]);
        if (v === undefined) delete (doc as typeof mine)[k];
        else (doc as typeof mine)[k] = v;
      }
      break;
    }
    case "markdown":
    case "json": {
      const b = base as typeof mine;
      const t = theirs as typeof mine;
      const fields = mergeFields(b.fields, mine.fields, t.fields, pick);
      doc = mine.kind === "markdown" ? { kind: "markdown", fields, body: body((b as { body: string }).body, mine.body, (t as { body: string }).body) } : { kind: "json", fields };
      break;
    }
    case "claim": {
      const b = base as typeof mine;
      const t = theirs as typeof mine;
      doc = { kind: "claim", statement: pick("The statement", b.statement, mine.statement, t.statement), value: pick("The value", b.value, mine.value, t.value) };
      break;
    }
    case "asset": {
      const b = base as typeof mine;
      const t = theirs as typeof mine;
      doc = { ...t, alt: pick("The description", b.alt, mine.alt, t.alt) };
      break;
    }
  }
  return conflicts.length ? { conflicts } : { doc };
}

/** Fields by path: each takes the side that changed its value; their order and labels are theirs. */
function mergeFields(base: EntryField[], mine: EntryField[], theirs: EntryField[], pick: <T>(label: string, b: T, m: T, t: T) => T): EntryField[] {
  const at = (list: EntryField[], path: string) => list.find((f) => f.path === path);
  const out = theirs.map((t) => {
    const m = at(mine, t.path);
    const b = at(base, t.path);
    if (!m) return t;
    // A list merges as a whole: its items are what a save sends.
    if (t.items || m.items) {
      const key = (f?: EntryField) => (f ? JSON.stringify(f.items ?? null) : undefined);
      const chosen = pick(t.label, key(b), key(m), key(t));
      const items = chosen === key(m) ? m.items : t.items;
      return { ...t, ...(items ? { items, value: items.join(", ") } : {}) };
    }
    return { ...t, value: pick(t.label, b?.value, m.value, t.value) ?? t.value };
  });
  // A field only this side has (a new one): kept.
  for (const m of mine) if (!at(theirs, m.path) && !at(base, m.path)) out.push(m);
  return out;
}

// ------------------------------------------------------------ text by blocks

/** A Markdown body's blocks: paragraphs between blank lines, a fenced code block whole. */
export function blocksOf(text: string): string[] {
  const blocks: string[] = [];
  let cur: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (cur.length) blocks.push(cur.join("\n"));
    cur = [];
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const open = /^\s*(```+|~~~+)/.exec(line)?.[1] ?? null;
    if (fence) {
      cur.push(line);
      if (open && open.startsWith(fence)) fence = null;
      continue;
    }
    if (open) fence = open;
    if (line.trim() === "" && !fence) flush();
    else cur.push(line);
  }
  flush();
  return blocks;
}

/** A three-way merge of two edits to `base`, block by block. */
export function mergeText(base: string, mine: string, theirs: string): { text: string } | { conflicts: string[] } {
  if (mine === theirs || theirs === base) return { text: mine };
  if (mine === base) return { text: theirs };
  const b = blocksOf(base);
  const m = blocksOf(mine);
  const t = blocksOf(theirs);
  const mb = matches(b, m);
  const tb = matches(b, t);
  const out: string[] = [];
  const conflicts: string[] = [];
  let i = 0;
  let a = 0;
  let c = 0;
  const chunk = (bEnd: number, mEnd: number, tEnd: number) => {
    const bs = b.slice(i, bEnd);
    const ms = m.slice(a, mEnd);
    const ts = t.slice(c, tEnd);
    const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, k) => v === y[k]);
    if (same(ms, bs)) out.push(...ts);
    else if (same(ts, bs) || same(ms, ts)) out.push(...ms);
    else if (bs.length === ms.length && bs.length === ts.length) {
      // Neighbouring paragraphs, each changed in place by one side: block by block.
      for (let k = 0; k < bs.length; k++) {
        if (ms[k] === bs[k] || ms[k] === ts[k]) out.push(ts[k]!);
        else if (ts[k] === bs[k]) out.push(ms[k]!);
        else {
          conflicts.push(quote(bs[k]!));
          out.push(ms[k]!);
        }
      }
    } else {
      conflicts.push(quote(bs[0] ?? ms[0] ?? ts[0] ?? ""));
      out.push(...ms);
    }
  };
  for (let k = 0; k < b.length; k++) {
    const x = mb[k];
    const y = tb[k];
    // A block of the base both sides kept, past where each side has got to: everything before it is one chunk.
    if (x === undefined || y === undefined || x < a || y < c) continue;
    chunk(k, x, y);
    out.push(b[k]!);
    i = k + 1;
    a = x + 1;
    c = y + 1;
  }
  chunk(b.length, m.length, t.length);
  return conflicts.length ? { conflicts } : { text: out.join("\n\n") + (/\n$/.test(theirs) ? "\n" : "") };
}

/** For each block of `a`, the index of the block of `b` it is kept as (a longest common subsequence). */
function matches(a: string[], b: string[]): (number | undefined)[] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let x = n - 1; x >= 0; x--) for (let y = m - 1; y >= 0; y--) dp[x]![y] = a[x] === b[y] ? dp[x + 1]![y + 1]! + 1 : Math.max(dp[x + 1]![y]!, dp[x]![y + 1]!);
  const out: (number | undefined)[] = new Array(n).fill(undefined);
  let x = 0;
  let y = 0;
  while (x < n && y < m) {
    if (a[x] === b[y]) {
      out[x] = y;
      x++;
      y++;
    } else if (dp[x + 1]![y]! >= dp[x]![y + 1]!) x++;
    else y++;
  }
  return out;
}

function quote(block: string): string {
  const words = block.replace(/^[#>*\-\d.\s]+/, "").replace(/[*_`[\]]/g, "").replace(/\s+/g, " ").trim();
  return `“${words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words}”`;
}
