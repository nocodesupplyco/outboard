// outboard.json's `ui`: how a site's developers shape Outboard's own interface,
// one key with one reader. `content` sets the Content panel's
// sections; `tabs` sets the pill's tabs. A bad value is
// warned once and Outboard's own stands, as with `theme`.
//
// `ui.content.sections` lists the sections Content opens on, in order:
//
//   "ui": { "content": { "sections": [
//     { "show": "pages" },
//     { "show": "pages", "label": "Docs", "match": "/docs/**" },
//     { "show": "collection:blog", "label": "Blog posts" },
//     { "show": "claims", "folders": "hand" }
//   ] } }
//
// `show` picks a kind; `match` splits a kind across sections by address (a
// page, or an entry with one) or id (anything else); `folders` is `address`,
// `hand` or `none`. A thing goes to the first section whose `match` takes it,
// else the first of its kind with none; what no section takes falls into an
// automatic "Other", so nothing becomes unreachable. Each section's id keys
// its arrangement in structure.json: a kind's own id (`pages`,
// `c-<collection>`, `globals`, `claims`, `assets`) for its first section, else
// `id` as given, else one made from the label.
//
// `ui.content.gated` lists the site's pages behind Outboard's sign-in,
// which Outboard's crawl of the site can't read, as it reads the site
// signed out: `[{ "path": "/analytics", "title": "Analytics" }]`. They show in
// their own section, Gated (`"show": "gated"` places it in a list of sections).

export type ContentShow = "pages" | "gated" | "globals" | "claims" | "assets" | `collection:${string}`;
export type ContentFolders = "address" | "hand" | "none";

export interface ContentSectionConfig {
  id: string;
  show: ContentShow;
  label?: string;
  match?: string;
  folders?: ContentFolders;
}

/** A page of the site's behind Outboard's sign-in, listed since no crawl can read it. */
export interface GatedPage {
  path: string;
  title: string;
}

export interface ContentConfig {
  /** Empty: Outboard's own sections. */
  sections: ContentSectionConfig[];
  gated?: GatedPage[];
}

/** One tab on the pill: a panel's handle, and the name it shows by, if not its own. */
export interface TabConfig {
  show: string;
  label?: string;
}

export interface UiConfig {
  content?: ContentConfig;
  /** The pill's tabs, in order; one not listed is off the pill. */
  tabs?: TabConfig[];
}

/** Outboard's own tabs, by the handles outboard.json names them with. */
export const TAB_HANDLES = ["chat", "content", "search", "inbox", "settings"] as const;
const TAB = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_TABS = 12;
const MAX_TAB_LABEL = 24;

const SECTION_ID = /^[a-z][a-z0-9-]{0,79}$/;
const COLLECTION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const MAX_SECTIONS = 40;
const MAX_LABEL = 40;
const MAX_GATED = 100;
const GATED_PATH = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]{0,199}$/;
/** Reserved for the automatic section that holds what no other takes. */
export const OTHER_SECTION = "other";

/** A kind's own section id: the one its arrangement was kept under before any config. */
export const kindId = (show: ContentShow): string => (show.startsWith("collection:") ? `c-${show.slice("collection:".length)}` : show);

const slug = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** outboard.json's `ui` → what Outboard can use of it; each bad value warned and left out. */
export function parseUi(raw: unknown, warn: (message: string) => void = () => {}): UiConfig {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    warn("outboard.json › ui must be an object; Outboard's own interface stands.");
    return {};
  }
  const out: UiConfig = {};
  const content = parseContent((raw as Record<string, unknown>).content, warn);
  if (content) out.content = content;
  const tabs = parseTabs((raw as Record<string, unknown>).tabs, warn);
  if (tabs) out.tabs = tabs;
  return out;
}

// `ui.tabs` lists the pill's tabs, in order, each a handle or
// `{ "show": <handle>, "label": <name> }`:
//
//   "ui": { "tabs": ["content", { "show": "chat", "label": "Feedback" }, "inbox", "settings"] }
//
// A tab not listed is off the pill: its panel still opens from wherever else
// it does (a notification, ⌘K). Settings is always on it, last if unlisted,
// since it is where an admin changes this. A handle Outboard doesn't know is
// kept, for a panel a site adds; the overlay skips one that never registers.
function parseTabs(raw: unknown, warn: (message: string) => void): TabConfig[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length === 0) {
    warn("outboard.json › ui.tabs must be a list of tabs; Outboard's own stand.");
    return undefined;
  }
  const tabs: TabConfig[] = [];
  raw.slice(0, MAX_TABS).forEach((t, i) => {
    const at = `ui.tabs[${i}]`;
    const { show, label } = typeof t === "string" ? { show: t, label: undefined } : t && typeof t === "object" && !Array.isArray(t) ? (t as Record<string, unknown>) : { show: undefined, label: undefined };
    if (typeof show !== "string" || !TAB.test(show)) return warn(`outboard.json › ${at}: ${JSON.stringify(t)} is not a tab's handle (${TAB_HANDLES.join(", ")}); left out.`);
    if (tabs.some((x) => x.show === show)) return warn(`outboard.json › ${at}: ${show} is listed twice; the first stands.`);
    const name = typeof label === "string" && label.trim() ? label.trim().slice(0, MAX_TAB_LABEL) : undefined;
    if (label !== undefined && !name) warn(`outboard.json › ${at}.label must be words; the tab's own name stands.`);
    tabs.push({ show, ...(name ? { label: name } : {}) });
  });
  if (tabs.length === 0) return undefined;
  if (!tabs.some((t) => t.show === "settings")) {
    warn("outboard.json › ui.tabs leaves out settings; it stays on the pill, last, since that is where it is changed.");
    tabs.push({ show: "settings" });
  }
  return tabs;
}

/** `ui.content.gated` → the pages it names, each with a path and a title; a bad one warned and left out. */
function parseGated(raw: unknown, warn: (message: string) => void): GatedPage[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    warn("outboard.json › ui.content.gated must be a list of pages; none are listed.");
    return undefined;
  }
  const out: GatedPage[] = [];
  const seen = new Set<string>();
  raw.slice(0, MAX_GATED).forEach((g, i) => {
    const at = `ui.content.gated[${i}]`;
    const { path, title } = (g && typeof g === "object" && !Array.isArray(g) ? g : {}) as Record<string, unknown>;
    if (typeof path !== "string" || !GATED_PATH.test(path) || path.startsWith("//")) return warn(`outboard.json › ${at}.path must be the page's path on the site, like "/analytics"; left out.`);
    const p = path.length > 1 ? path.replace(/\/+$/, "") : path;
    if (seen.has(p)) return;
    seen.add(p);
    const name = typeof title === "string" && title.trim() ? title.trim().slice(0, 80) : undefined;
    if (title !== undefined && !name) warn(`outboard.json › ${at}.title must be words; the page is named by its path.`);
    out.push({ path: p, title: name ?? (p.split("/").filter(Boolean).pop() ?? "Home").replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase()) });
  });
  return out;
}

function parseContent(raw: unknown, warn: (message: string) => void): ContentConfig | undefined {
  if (raw === undefined) return undefined;
  const gated = parseGated((raw as { gated?: unknown } | null)?.gated, warn);
  const list = (raw as { sections?: unknown } | null)?.sections;
  if (!Array.isArray(list)) {
    if (list !== undefined || !gated) warn("outboard.json › ui.content.sections must be a list; Content shows its own sections.");
    return gated?.length ? { sections: [], gated } : undefined;
  }
  const sections: ContentSectionConfig[] = [];
  const taken = new Set<string>([OTHER_SECTION]);
  list.slice(0, MAX_SECTIONS).forEach((s, i) => {
    const at = `ui.content.sections[${i}]`;
    if (!s || typeof s !== "object" || Array.isArray(s)) return warn(`outboard.json › ${at} must be an object; left out.`);
    const { id, show, label, match, folders } = s as Record<string, unknown>;
    if (typeof show !== "string" || !(["pages", "gated", "globals", "claims", "assets"].includes(show) || (show.startsWith("collection:") && COLLECTION.test(show.slice(11))))) {
      return warn(`outboard.json › ${at}.show: ${JSON.stringify(show)} is not pages, gated, collection:<name>, globals, claims or assets; left out.`);
    }
    const kind = show as ContentShow;
    const name = typeof label === "string" && label.trim() ? label.trim().slice(0, MAX_LABEL) : undefined;
    if (label !== undefined && !name) warn(`outboard.json › ${at}.label must be words; the kind's own label stands.`);
    const pattern = typeof match === "string" && match.trim() && match.length <= 200 ? match.trim() : undefined;
    if (match !== undefined && !pattern) warn(`outboard.json › ${at}.match must be an address or id pattern; the section takes everything of its kind.`);
    const fold = folders === "address" || folders === "hand" || folders === "none" ? folders : undefined;
    if (folders !== undefined && !fold) warn(`outboard.json › ${at}.folders: ${JSON.stringify(folders)} is not address, hand or none; the kind's own stands.`);
    let sid: string | undefined;
    if (id !== undefined) {
      if (typeof id === "string" && SECTION_ID.test(id) && !taken.has(id)) taken.add((sid = id));
      else warn(`outboard.json › ${at}.id: ${JSON.stringify(id)} is taken or not lowercase letters, digits and dashes; one is made for it.`);
    }
    sections.push({ id: sid ?? "", show: kind, ...(name ? { label: name } : {}), ...(pattern ? { match: pattern } : {}), ...(fold ? { folders: fold } : {}) });
  });
  // A kind's own id goes to its section that takes everything (no match), else its first, so arranging done before the config stays.
  for (const pass of [(s: ContentSectionConfig) => !s.match, () => true]) {
    for (const s of sections) {
      if (!s.id && pass(s) && !taken.has(kindId(s.show))) taken.add((s.id = kindId(s.show)));
    }
  }
  for (const s of sections) {
    if (s.id) continue;
    const base = `${kindId(s.show)}-${slug(s.label ?? s.match ?? "") || "more"}`.slice(0, 80);
    let sid = base;
    for (let n = 2; taken.has(sid); n++) sid = `${base}-${n}`;
    taken.add((s.id = sid));
  }
  return { sections, ...(gated?.length ? { gated } : {}) };
}
