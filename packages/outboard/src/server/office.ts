// The words in an Office file: a Word document as paragraphs, a
// spreadsheet as CSV per sheet, slides as their text in order — so an agent
// reads a docx, xlsx or pptx someone attached the way it reads a PDF. Each is
// a zip of XML; the zip is read by hand and inflated by the platform's own
// DecompressionStream (browsers, Node 18+, Workers), so nothing is added.

/** The text to hand a model, at most this many characters. */
export const MAX_OFFICE_TEXT = 60_000;
/** An entry larger than this once inflated isn't read (a zip bomb, or a giant sheet). */
const MAX_ENTRY_BYTES = 24 * 1024 * 1024;
const MAX_ROWS = 2000;

const dec = new TextDecoder();

interface ZipEntry {
  name: string;
  method: number;
  size: number;
  offset: number;
  compressed: number;
}

/** A zip's entries by name, from its central directory; null when it isn't one. */
function zipEntries(bytes: Uint8Array): Map<string, ZipEntry> | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const out = new Map<string, ZipEntry>();
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) return null;
    const method = view.getUint16(p + 10, true);
    const compressed = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const offset = view.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    out.set(name, { name, method, size, offset, compressed });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array | null> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** One entry's text, or null when it's missing, too large or can't be read. */
async function readEntry(bytes: Uint8Array, entries: Map<string, ZipEntry>, name: string): Promise<string | null> {
  const e = entries.get(name);
  if (!e || e.size > MAX_ENTRY_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (e.offset + 30 > bytes.length || view.getUint32(e.offset, true) !== 0x04034b50) return null;
  const start = e.offset + 30 + view.getUint16(e.offset + 26, true) + view.getUint16(e.offset + 28, true);
  const data = bytes.subarray(start, start + e.compressed);
  try {
    if (e.method === 0) return dec.decode(data);
    if (e.method === 8) {
      const out = await inflate(data, MAX_ENTRY_BYTES);
      return out ? dec.decode(out) : null;
    }
  } catch {
    return null;
  }
  return null;
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITY[e] ?? m;
  });
}

/** The XML as a run of tags and text, in order. */
function* tokens(xml: string): Generator<{ tag: string; close: boolean; self: boolean; attrs: string } | { text: string }> {
  const re = /<(\/?)([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|<[!?][^>]*>|([^<]+)/g;
  for (let m; (m = re.exec(xml)); ) {
    if (m[5] !== undefined) yield { text: m[5] };
    else if (m[2]) yield { tag: m[2], close: m[1] === "/", self: m[4] === "/", attrs: m[3] ?? "" };
  }
}

const attr = (attrs: string, name: string) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)?.[1];

/** A Word document as text: a paragraph a line, headings marked `#`, list items `-`, a table's cells split by `|`. */
function docxText(xml: string): string {
  const lines: string[] = [];
  let line = "";
  let prefix = "";
  let inText = false;
  let cells: string[] | null = null;
  let depth = 0; // tables inside tables read flat
  for (const t of tokens(xml)) {
    if ("text" in t) {
      if (inText) line += unescapeXml(t.text);
      continue;
    }
    switch (t.tag) {
      case "w:t":
        inText = !t.close && !t.self;
        break;
      case "w:tab":
        if (!t.close) line += "\t";
        break;
      case "w:br":
      case "w:cr":
        if (!t.close) line += "\n";
        break;
      case "w:pStyle": {
        const v = attr(t.attrs, "w:val") ?? "";
        const h = /^(?:Heading|heading)\s?([1-6])$/.exec(v);
        if (h) prefix = `${"#".repeat(Number(h[1]))} `;
        else if (/^Title$/i.test(v)) prefix = "# ";
        else if (/^List/i.test(v)) prefix = "- ";
        break;
      }
      case "w:numPr":
        if (!t.close && !prefix) prefix = "- ";
        break;
      case "w:p":
        if (t.close || t.self) {
          const text = line.trim();
          if (cells) cells[cells.length - 1] = `${cells[cells.length - 1]}${cells[cells.length - 1] && text ? " " : ""}${text}`;
          else if (text) lines.push(prefix + text);
          line = "";
          prefix = "";
        }
        break;
      case "w:tbl":
        depth += t.close ? -1 : 1;
        if (t.close && depth === 0) lines.push("");
        break;
      case "w:tr":
        if (depth > 1) break;
        if (!t.close) cells = [];
        else if (cells) {
          if (cells.some((c) => c)) lines.push(`| ${cells.join(" | ")} |`);
          cells = null;
        }
        break;
      case "w:tc":
        if (depth <= 1 && !t.close && cells) cells.push("");
        break;
    }
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of /^[A-Z]+/.exec(ref)?.[0] ?? "") n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** A sheet as CSV: each cell's shown value (shared strings looked up), blank cells kept in place. */
function sheetCsv(xml: string, shared: string[]): { csv: string; rows: number; cut: boolean } {
  const rows: string[][] = [];
  let row: string[] | null = null;
  let cell: { col: number; type: string } | null = null;
  let value = "";
  let inValue = false;
  let cut = false;
  for (const t of tokens(xml)) {
    if ("text" in t) {
      if (inValue) value += t.text;
      continue;
    }
    if (t.tag === "row") {
      if (!t.close) {
        if (rows.length >= MAX_ROWS) {
          cut = true;
          break;
        }
        row = [];
        if (t.self) {
          rows.push(row);
          row = null;
        }
      } else if (row) {
        rows.push(row);
        row = null;
      }
    } else if (t.tag === "c") {
      if (!t.close) {
        const col = columnIndex(attr(t.attrs, "r") ?? "");
        cell = { col: col >= 0 ? col : (row?.length ?? 0), type: attr(t.attrs, "t") ?? "n" };
        value = "";
        if (t.self) cell = null;
      } else if (cell && row) {
        let v = unescapeXml(value);
        if (cell.type === "s") v = shared[Number(v)] ?? "";
        else if (cell.type === "b") v = v === "1" ? "TRUE" : "FALSE";
        while (row.length < cell.col) row.push("");
        row[cell.col] = v;
        cell = null;
      }
    } else if (t.tag === "v" || t.tag === "t") {
      if (cell) inValue = !t.close && !t.self;
    }
  }
  // Trailing empty rows and columns say nothing.
  while (rows.length && rows[rows.length - 1]!.every((c) => !c)) rows.pop();
  const width = Math.max(0, ...rows.map((r) => r.reduce((w, c, i) => (c ? i + 1 : w), 0)));
  return { csv: rows.map((r) => Array.from({ length: width }, (_, i) => csvCell(r[i] ?? "")).join(",")).join("\n"), rows: rows.length, cut };
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const out: string[] = [];
  let cur: string | null = null;
  let inText = false;
  let phonetic = 0;
  for (const t of tokens(xml)) {
    if ("text" in t) {
      if (inText && cur !== null && phonetic === 0) cur += unescapeXml(t.text);
      continue;
    }
    if (t.tag === "si") {
      if (!t.close) cur = "";
      if (t.close || t.self) {
        out.push(cur ?? "");
        cur = null;
      }
    } else if (t.tag === "rPh") phonetic += t.close ? -1 : t.self ? 0 : 1;
    else if (t.tag === "t") inText = !t.close && !t.self;
  }
  return out;
}

/** Where a workbook or a presentation keeps each part, by relationship id. */
function relationships(xml: string | null, base: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!xml) return out;
  for (const m of xml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1]!, "Id");
    const target = attr(m[1]!, "Target");
    if (!id || !target) continue;
    out.set(id, target.startsWith("/") ? target.slice(1) : `${base}${target}`.replace(/[^/]+\/\.\.\//g, ""));
  }
  return out;
}

async function xlsxText(bytes: Uint8Array, entries: Map<string, ZipEntry>): Promise<string> {
  const shared = sharedStrings(await readEntry(bytes, entries, "xl/sharedStrings.xml"));
  const workbook = (await readEntry(bytes, entries, "xl/workbook.xml")) ?? "";
  const rels = relationships(await readEntry(bytes, entries, "xl/_rels/workbook.xml.rels"), "xl/");
  const sheets = [...workbook.matchAll(/<sheet\b([^>]*)\/?>/g)].map((m) => ({ name: unescapeXml(attr(m[1]!, "name") ?? "Sheet"), path: rels.get(attr(m[1]!, "r:id") ?? "") ?? "", hidden: /state="(?:hidden|veryHidden)"/.test(m[1]!) }));
  const parts: string[] = [];
  for (const s of sheets) {
    if (s.hidden) continue;
    const xml = await readEntry(bytes, entries, s.path);
    if (xml === null) continue;
    const { csv, rows, cut } = sheetCsv(xml, shared);
    parts.push(`## Sheet: ${s.name} (${rows}${cut ? "+" : ""} rows, as CSV)\n${csv}${cut ? `\n… (only the first ${MAX_ROWS} rows)` : ""}`);
  }
  return parts.join("\n\n");
}

/** Slides in order, each its title and text a paragraph a line. */
async function pptxText(bytes: Uint8Array, entries: Map<string, ZipEntry>): Promise<string> {
  const pres = (await readEntry(bytes, entries, "ppt/presentation.xml")) ?? "";
  const rels = relationships(await readEntry(bytes, entries, "ppt/_rels/presentation.xml.rels"), "ppt/");
  let order = [...pres.matchAll(/<p:sldId\b([^>]*)\/?>/g)].map((m) => rels.get(attr(m[1]!, "r:id") ?? "") ?? "").filter(Boolean);
  if (order.length === 0) {
    order = [...entries.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1]));
  }
  const parts: string[] = [];
  for (const [i, path] of order.entries()) {
    const xml = await readEntry(bytes, entries, path);
    if (xml === null) continue;
    const lines: string[] = [];
    let line = "";
    let inText = false;
    for (const t of tokens(xml)) {
      if ("text" in t) {
        if (inText) line += unescapeXml(t.text);
      } else if (t.tag === "a:t") inText = !t.close && !t.self;
      else if (t.tag === "a:br" && !t.close) line += "\n";
      else if (t.tag === "a:p" && (t.close || t.self)) {
        if (line.trim()) lines.push(line.trim());
        line = "";
      }
    }
    parts.push(`## Slide ${i + 1}\n${lines.join("\n")}`);
  }
  return parts.join("\n\n");
}

/** The words in a docx, xlsx or pptx, capped at `max` characters; null when the file isn't one Outboard can read. */
export async function officeText(bytes: Uint8Array, ext: string, max = MAX_OFFICE_TEXT): Promise<string | null> {
  const entries = zipEntries(bytes);
  if (!entries) return null;
  let text: string | null = null;
  if (ext === "docx") {
    const xml = await readEntry(bytes, entries, "word/document.xml");
    text = xml === null ? null : docxText(xml);
  } else if (ext === "xlsx") text = entries.has("xl/workbook.xml") ? await xlsxText(bytes, entries) : null;
  else if (ext === "pptx") text = entries.has("ppt/presentation.xml") || [...entries.keys()].some((n) => n.startsWith("ppt/slides/")) ? await pptxText(bytes, entries) : null;
  if (text === null) return null;
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}

/** Whether `officeText` reads this extension. */
export const OFFICE_EXTS = new Set(["docx", "xlsx", "pptx"]);
