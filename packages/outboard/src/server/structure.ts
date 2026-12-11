// How people arrange the Content panel: folders made by hand for
// what has no address (claims, globals, a collection's entries), and the
// order a level was dragged into, one for everyone. One file beside
// outboard.json, `outboard/structure.json`, saved like Settings: on the
// branch Outboard reads settings from, one commit per change, so every
// release sees the same arrangement. It organizes the panel, never the
// content, so it rides no release and never publishes.
//
// Changes travel as operations, not as the whole file: the overlay applies
// one at once (the panel moves before the save), the server applies the
// same one to the file as it stands, so two people arranging at once both
// land. Pure, shared by both.

export interface HandFolder {
  id: string;
  name: string;
  /** The folder it sits in; absent at the section's top. */
  in?: string;
  /** What it holds, by id. */
  items: string[];
}

export interface SectionStructure {
  folders: HandFolder[];
  /** A level's order, by the level's id ("" for the section's top, else a folder's id): its rows' keys, an item's id or `folder:<id>`. Rows it doesn't list follow it, A to Z. */
  orders: Record<string, string[]>;
}

export interface Structure {
  sections: Record<string, SectionStructure>;
}

export type StructureOp =
  | { op: "folder"; section: string; id: string; name: string; in?: string | null }
  | { op: "rename"; section: string; id: string; name: string }
  /** What it held, folders too, goes up to where it sat. */
  | { op: "delete"; section: string; id: string }
  /** Things (by id) and folders (`folder:<id>`) into a folder, or to the section's top with null. */
  | { op: "move"; section: string; keys: string[]; to: string | null }
  /** A level's order; null sorts it A to Z again. */
  | { op: "order"; section: string; level: string; keys: string[] | null };

export const FOLDER_KEY = "folder:";
const MAX_FOLDERS = 500;
const MAX_KEYS = 5000;
const MAX_NAME = 80;
const ID = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/;
const SECTION = /^[a-z][a-z0-9-]{0,79}$/;

export const emptyStructure = (): Structure => ({ sections: {} });

const isKey = (k: unknown): k is string => typeof k === "string" && k.length > 0 && k.length <= 400;

/** The file as read: anything it can't use left out, never an error (a hand edit can't break the panel). */
export function normalizeStructure(raw: unknown): Structure {
  const out = emptyStructure();
  const sections = (raw as { sections?: unknown } | null)?.sections;
  if (!sections || typeof sections !== "object") return out;
  for (const [name, value] of Object.entries(sections as Record<string, unknown>)) {
    if (!SECTION.test(name) || !value || typeof value !== "object") continue;
    const v = value as { folders?: unknown; orders?: unknown };
    const folders: HandFolder[] = [];
    const seen = new Set<string>();
    for (const f of Array.isArray(v.folders) ? v.folders.slice(0, MAX_FOLDERS) : []) {
      const { id, name: fname, in: parent, items } = (f ?? {}) as Record<string, unknown>;
      if (typeof id !== "string" || !ID.test(id) || seen.has(id) || typeof fname !== "string" || !fname.trim()) continue;
      seen.add(id);
      folders.push({ id, name: fname.trim().slice(0, MAX_NAME), ...(typeof parent === "string" && parent ? { in: parent } : {}), items: Array.isArray(items) ? [...new Set(items.filter(isKey))].slice(0, MAX_KEYS) : [] });
    }
    // A folder inside one that's gone, or inside itself by a loop, sits at the top.
    const ids = new Set(folders.map((f) => f.id));
    for (const f of folders) {
      if (f.in && (!ids.has(f.in) || loops(folders, f))) delete f.in;
    }
    const orders: Record<string, string[]> = {};
    if (v.orders && typeof v.orders === "object") {
      for (const [level, keys] of Object.entries(v.orders as Record<string, unknown>)) {
        if ((level === "" || ID.test(level)) && Array.isArray(keys)) orders[level] = [...new Set(keys.filter(isKey))].slice(0, MAX_KEYS);
      }
    }
    out.sections[name] = { folders, orders };
  }
  return out;
}

function loops(folders: HandFolder[], start: HandFolder): boolean {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const seen = new Set<string>([start.id]);
  for (let at = start.in; at; at = byId.get(at)?.in) {
    if (seen.has(at)) return true;
    seen.add(at);
  }
  return false;
}

/** The file to write: empty sections, folders' empty `in` and empty orders left out. */
export function serializeStructure(s: Structure): Record<string, unknown> {
  const sections: Record<string, unknown> = {};
  for (const [name, sec] of Object.entries(s.sections)) {
    const orders = Object.fromEntries(Object.entries(sec.orders).filter(([, keys]) => keys.length > 0));
    if (!sec.folders.length && !Object.keys(orders).length) continue;
    sections[name] = { ...(sec.folders.length ? { folders: sec.folders } : {}), ...(Object.keys(orders).length ? { orders } : {}) };
  }
  return { $schema: "outboard/structure/v0.1", sections };
}

/** A new folder's id from its name: its words, then a few letters so two "Pricing"s don't meet. */
export function folderId(name: string, taken: Iterable<string> = []): string {
  const base = name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "folder";
  const used = new Set(taken);
  for (;;) {
    const id = `${base}-${Math.random().toString(36).slice(2, 6)}`;
    if (!used.has(id)) return id;
  }
}

/** Check an operation's shape; the reason when it can't be applied to anything. */
export function checkOp(op: unknown): string | null {
  if (!op || typeof op !== "object") return "An operation must be an object.";
  const o = op as Record<string, unknown>;
  if (typeof o.section !== "string" || !SECTION.test(o.section)) return "`section` must be a section's id.";
  const name = (v: unknown) => typeof v === "string" && v.trim().length > 0 && v.trim().length <= MAX_NAME;
  switch (o.op) {
    case "folder":
      if (typeof o.id !== "string" || !ID.test(o.id)) return "A new folder needs an `id`.";
      if (!name(o.name)) return `A folder's name is 1 to ${MAX_NAME} characters.`;
      if (o.in != null && (typeof o.in !== "string" || !ID.test(o.in))) return "`in` must be a folder's id.";
      return null;
    case "rename":
      if (typeof o.id !== "string") return "`id` names the folder.";
      return name(o.name) ? null : `A folder's name is 1 to ${MAX_NAME} characters.`;
    case "delete":
      return typeof o.id === "string" ? null : "`id` names the folder.";
    case "move":
      if (!Array.isArray(o.keys) || !o.keys.length || o.keys.length > MAX_KEYS || !o.keys.every(isKey)) return "`keys` lists what moves.";
      return o.to === null || typeof o.to === "string" ? null : "`to` is a folder's id, or null for the top.";
    case "order":
      if (typeof o.level !== "string") return "`level` names the folder, or \"\" for the top.";
      return o.keys === null || (Array.isArray(o.keys) && o.keys.length <= MAX_KEYS && o.keys.every(isKey)) ? null : "`keys` is the level's order, or null.";
    default:
      return "`op` is folder, rename, delete, move or order.";
  }
}

/** Apply operations to a structure, returning a new one. One that no longer fits (its folder gone) changes nothing. */
export function applyOps(s: Structure, ops: StructureOp[]): Structure {
  const next: Structure = { sections: Object.fromEntries(Object.entries(s.sections).map(([k, v]) => [k, { folders: v.folders.map((f) => ({ ...f, items: [...f.items] })), orders: { ...v.orders } }])) };
  for (const op of ops) {
    const sec = (next.sections[op.section] ??= { folders: [], orders: {} });
    const find = (id: string) => sec.folders.find((f) => f.id === id);
    switch (op.op) {
      case "folder": {
        if (find(op.id) || sec.folders.length >= MAX_FOLDERS) break;
        const parent = op.in && find(op.in) ? op.in : undefined;
        sec.folders.push({ id: op.id, name: op.name.trim().slice(0, MAX_NAME), ...(parent ? { in: parent } : {}), items: [] });
        break;
      }
      case "rename": {
        const f = find(op.id);
        if (f) f.name = op.name.trim().slice(0, MAX_NAME);
        break;
      }
      case "delete": {
        const f = find(op.id);
        if (!f) break;
        const parent = f.in ? find(f.in) : undefined;
        if (parent) parent.items.push(...f.items.filter((k) => !parent.items.includes(k)));
        for (const child of sec.folders) if (child.in === f.id) (parent ? (child.in = parent.id) : delete child.in);
        sec.folders = sec.folders.filter((x) => x !== f);
        delete sec.orders[f.id];
        break;
      }
      case "move": {
        const to = op.to === null ? undefined : find(op.to);
        if (op.to !== null && !to) break;
        for (const key of op.keys) {
          if (key.startsWith(FOLDER_KEY)) {
            const f = find(key.slice(FOLDER_KEY.length));
            if (!f || f === to) continue;
            const was = f.in;
            if (to) f.in = to.id;
            else delete f.in;
            if (loops(sec.folders, f)) (was ? (f.in = was) : delete f.in);
          } else {
            for (const f of sec.folders) f.items = f.items.filter((k) => k !== key);
            to?.items.push(key);
          }
        }
        break;
      }
      case "order": {
        // An address folder's level (/blog among the pages) is kept by its id as a hand folder's is.
        if (op.keys === null) delete sec.orders[op.level];
        else sec.orders[op.level] = [...new Set(op.keys)];
        break;
      }
    }
  }
  return next;
}

/** A change in words, for its commit: "Content: move 2 claims to Pricing". */
export function describeOps(s: Structure, ops: StructureOp[]): string {
  const op = ops[0];
  if (!op) return "arrange";
  const name = (id: string) => s.sections[op.section]?.folders.find((f) => f.id === id)?.name ?? id;
  const section = op.section.replace(/^c-/, "");
  switch (op.op) {
    case "folder":
      return `add the folder “${op.name.trim()}” to ${section}`;
    case "rename":
      return `rename “${name(op.id)}” to “${op.name.trim()}”`;
    case "delete":
      return `delete the folder “${name(op.id)}”`;
    case "move":
      return `move ${op.keys.length === 1 ? "one thing" : `${op.keys.length} things`} in ${section} to ${op.to === null ? "the top" : `“${name(op.to)}”`}`;
    case "order":
      return `${op.keys === null ? "sort" : "reorder"} ${op.level ? `“${name(op.level)}”` : section}${op.keys === null ? " A to Z" : ""}`;
  }
}
