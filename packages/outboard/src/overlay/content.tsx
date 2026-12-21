// Content in the sidebar (contracts §6):
// the same panel that holds comments holds the site's content — one
// modality, wider while it holds an editor. The navigator opens on sections
// you go into, with folders that follow each address. It lists the pages
// (clicking one goes there; clicking around the site works as well) and,
// on a corpus site, the collections, globals, claims and assets. An entry
// opens in the fallback editor: a page as a document — title, description,
// a Markdown body — other entries as their fields. Saving commits the change
// as the person on the active release; nothing is saved until Save, and
// nothing typed is lost before then: unsaved edits live in the store by
// entry (and in the tab's session storage), so leaving the editor — Back,
// closing the panel, opening another entry, a reload — keeps them.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ContentIndex, EntryView, IndexItem } from "../server/types.js";
import type { ContentConfig } from "../server/ui.js";
import { firstAgentName, getApi, openPage, setPrefs } from "./actions.js";
import { useEscape, useScrollEdges } from "./layers.js";
import { normalizePath, openByPage } from "./list.js";
import { pagePath } from "./page.js";
import { rememberContentAt, store, useApp } from "./store.js";
import { ChevronLeft, ChevronRight, CircleCheck, CircleIcon, FolderIcon, FolderPlus, GripIcon, More, Plus, GlobeIcon, ImageIcon, Minus, PageIcon, Pencil, QuoteIcon, StackIcon } from "./ui/icons.js";
import { buildSections, folderOf, placeAt, rowKey, type Folder, type Place, type Row, type Section } from "./content-sections.js";
import { FOLDER_KEY, folderId } from "../server/structure.js";
import { arrangeContent } from "./index-cache.js";
import { SearchToggle } from "./panel-tools.js";
import { openPalette } from "./palette.js";
import { removeFromRelease, useReleasePages } from "./release-pages.js";
import { useIndex } from "./index-cache.js";
import { useTabLabel } from "./panel-registry.js";

export { useIndex };
import { Loading, Menu, Tip, type MenuItem } from "./ui/primitives.js";
import { openRelease } from "./release.js";

const STATUS_TAG = { added: "New", deleted: "Removed", modified: "" } as const;

/** A name for a page the site no longer lists (a removed one): its path's last part, in words. */
export function titleFromPath(path: string): string {
  const last = path.split("/").filter(Boolean).pop();
  if (!last) return "Home";
  const words = decodeURIComponent(last).replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// ---------------------------------------------------------------- actions

// Entries as last read, by release, so opening one again shows at once and
// is read again behind it; and a read started on press, before the click
// lands.
const reads = new Map<string, { at: EntryView | null; running: Promise<EntryView> | null }>();
const readKey = (id: string) => `${store.get().session?.release?.slug ?? ""}\u0000${id}`;

// An asset as the index has it, for its picture before its entry is read.
export const opening = new Map<string, IndexItem>();

/** The entry as last read here, if it was. */
export function keptEntry(id: string): EntryView | null {
  return reads.get(readKey(id))?.at ?? null;
}

/** Remember `entry` as the newest read of it (a save's answer is one). */
export function keepEntry(entry: EntryView): void {
  const k = readKey(entry.id);
  reads.set(k, { at: entry, running: reads.get(k)?.running ?? null });
}

/** Read an entry, joining a read already under way. */
export function readEntry(id: string): Promise<EntryView> {
  const k = readKey(id);
  const was = reads.get(k);
  if (was?.running) return was.running;
  const running = getApi()
    .entry(id)
    .then((e) => {
      reads.set(k, { at: e, running: null });
      return e;
    })
    .catch((err: unknown) => {
      reads.set(k, { at: reads.get(k)?.at ?? null, running: null });
      throw err;
    });
  reads.set(k, { at: was?.at ?? null, running });
  return running;
}

/** Start reading an item's entry as a finger or pointer goes down on it. */
export function prefetchContent(item: IndexItem): void {
  if (item.kind !== "page") void readEntry(item.id).catch(() => undefined);
}

/** Open an entry, global, claim or asset in the editor; a page goes to the page. */
/** A page's settings as something the editor opens: every page has them, with or without content. */
export const settingsOf = (path: string, title: string): IndexItem => ({ kind: "entry", id: `page:${normalizePath(path)}`, title, path });

export function openContent(item: IndexItem): void {
  if (item.kind === "page") {
    openPage(item.path ?? item.id);
    return;
  }
  if (item.kind === "asset") opening.set(item.id, item);
  store.set({ view: { kind: "entry", id: item.id }, sidebarOpen: true, palette: null });
  setPrefs({ sidebarOpen: true });
}

/** Where the list was scrolled to as the page went, for the next page in the tab. */
const SCROLL_KEY = "outboard-content-scroll";
function saveContentScroll(at: string, top: number): void {
  try {
    if (top > 0) sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ at, top }));
    else sessionStorage.removeItem(SCROLL_KEY);
  } catch {
    /* private mode: the list starts at its top */
  }
}
/** The scroll kept for this place, once: a later visit to the panel starts at its top. */
function takeContentScroll(at: string | null): number {
  try {
    const kept = JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? "null") as { at: string; top: number } | null;
    sessionStorage.removeItem(SCROLL_KEY);
    return kept && kept.at === at && typeof kept.top === "number" ? kept.top : 0;
  } catch {
    return 0;
  }
}

/** Go to a place in Content: a section's id, then folder ids; `[]` is its list of sections. */
export function goContent(at: string[]): void {
  store.set({ contentAt: at, renamingFolder: null, ...(at.length === 0 ? { arranging: false } : {}) });
  rememberContentAt(at);
}

/** The sections the index makes, as the site's `ui.content` sets them, made once per index and config. */
const sectionsOf = new WeakMap<ContentIndex, { config: ContentConfig | undefined; sections: Section[] }>();
export function sectionsFor(index: ContentIndex): Section[] {
  const config = store.get().session?.ui?.content;
  let s = sectionsOf.get(index);
  if (!s || s.config !== config) sectionsOf.set(index, (s = { config, sections: buildSections(index, index.structure, config) }));
  return s.sections;
}

/** Where Content is, for the panel's head: null on its list of sections (or before the index is read). */
export function useContentPlace(): (Place & { back: string[]; backLabel: string; root: boolean }) | null {
  const index = useIndex();
  const at = useApp((s) => s.contentAt);
  const ui = useApp((s) => s.session?.ui?.content);
  const name = useTabLabel("content");
  return useMemo(() => {
    if (!index) return null;
    const sections = sectionsFor(index);
    const place = placeAt(sections, at);
    if (!place) return null;
    // A site with one section opens on it: there's nothing to go back to above it.
    const root = sections.length === 1 && place.folders.length === 0;
    const depth = place.folders.length;
    const back = [place.section.id, ...place.folders.slice(0, -1).map((f) => f.id)].slice(0, depth === 0 ? 0 : depth);
    const backLabel = depth === 0 ? `Back to ${name}` : `Back to ${depth === 1 ? place.section.label : place.folders[depth - 2]!.name}`;
    return { ...place, back, backLabel, root };
  }, [index, at, ui, name]);
}

const SECTION_ICON: Record<Section["kind"], () => React.ReactNode> = {
  pages: () => <PageIcon />,
  collection: () => <StackIcon />,
  globals: () => <GlobeIcon />,
  claims: () => <QuoteIcon />,
  assets: () => <ImageIcon />,
  other: () => <FolderIcon />,
};

/** The panel's title on Content: its name ("Content", or outboard.json's) on its sections; inside one, Back and where you are. Escape goes back up a level, and closes at the top. */
export function ContentHead({ name = "Content", onClose }: { name?: string; onClose: () => void }) {
  const place = useContentPlace();
  const searching = useApp((s) => s.pageQuery.trim() !== "");
  const deep = !!place && !place.root;
  useEscape(true, () => (deep && !searching ? goContent(place.back) : onClose()));
  // A search reaches every section from wherever it starts, so its head is all of Content.
  if (!place || searching) return <>{name}</>;
  return (
    <>
      {!place.root && (
        <Tip text={place.backLabel} prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn sb__back" onClick={() => goContent(place.back)}>
              <ChevronLeft />
            </button>
          )}
        </Tip>
      )}
      <span className="sb__titletext">{place.title}</span>
    </>
  );
}

export function openNavigator(): void {
  store.set({ view: { kind: "content" }, sidebarOpen: true, palette: null });
  setPrefs({ sidebarOpen: true });
}

export function isContentView(kind: string): boolean {
  return kind === "content" || kind === "entry";
}

/** A page's title as the site's index has it, else one made from its path. */
export function pageTitle(index: ContentIndex | null, path: string): string {
  return index?.pages.find((p) => normalizePath(p.id) === normalizePath(path))?.title ?? titleFromPath(path);
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const ICON: Record<IndexItem["kind"], () => React.ReactNode> = {
  page: () => <PageIcon />,
  entry: () => <StackIcon />,
  global: () => <GlobeIcon />,
  claim: () => <QuoteIcon />,
  asset: () => <ImageIcon />,
};

// ---------------------------------------------------------------- navigator

export function Navigator() {
  const index = useIndex();
  const ui = useApp((s) => s.session?.ui?.content);
  const unsaved = useApp((s) => s.unsaved);
  const threads = useApp((s) => s.threads);
  const scope = useApp((s) => s.scope);
  const agent = useApp((s) => s.session?.agents[0]?.name ?? "an agent");
  const releaseName = useApp((s) => s.session?.release?.name ?? "");
  const canEdit = useApp((s) => !!s.session?.user?.can.edit);
  // The release's pages first, labelled as its own: the pages it
  // added, edited or removed, those commented on in it, those added by hand.
  const rel = useReleasePages();
  const inRelease = rel.on;
  const q = useApp((s) => s.pageQuery);
  // Open comments per page, in the pin's shape on its row.
  const open = useMemo(() => openByPage(threads), [threads]);
  const here = normalizePath(pagePath());
  const match = (i: IndexItem) => !q.trim() || fold(`${i.title} ${i.id} ${i.detail ?? ""}`).includes(fold(q.trim()));
  const inIt = useMemo(() => new Set(rel.pages.map((p) => normalizePath(p.path))), [rel.pages]);

  // The entry each page shows, so a page row can open its content too.
  const entryFor = useMemo(() => {
    const m = new Map<string, IndexItem>();
    for (const i of index?.corpus?.items ?? []) if (i.kind === "entry" && i.path) m.set(normalizePath(i.path), i);
    return m;
  }, [index]);

  const releaseRows = useMemo(
    () =>
      rel.pages
        .map((d) => ({ ...d, page: index?.pages.find((p) => normalizePath(p.id) === normalizePath(d.path)) }))
        .filter((d) => !q.trim() || fold(`${d.page?.title ?? titleFromPath(d.path)} ${d.path}`).includes(fold(q.trim()))),
    [rel.pages, index, q],
  );

  const groups = useMemo(() => {
    if (!index) return [];
    const out: { id: string; label: string; items: IndexItem[] }[] = [];
    out.push({ id: "pages", label: inRelease ? "Other pages" : "Pages", items: index.pages.filter((p) => match(p) && !(inRelease && inIt.has(normalizePath(p.id)))) });
    if (index.corpus) {
      // A page's own content is one tap away on its row; list the rest.
      const onARow = new Set([...entryFor.values()].filter((e) => index.pages.some((p) => normalizePath(p.id) === normalizePath(e.path!))).map((e) => e.id));
      for (const c of index.corpus.collections) {
        const items = index.corpus.items.filter((i) => i.kind === "entry" && i.id.startsWith(`${c.name}/`) && !onARow.has(i.id) && match(i));
        out.push({ id: `c-${c.name}`, label: c.name === "pages" ? "Pages without an address" : c.label, items });
      }
      out.push({ id: "globals", label: "Globals", items: index.corpus.items.filter((i) => i.kind === "global" && match(i)) });
      out.push({ id: "claims", label: "Claims", items: index.corpus.items.filter((i) => i.kind === "claim" && match(i)) });
      out.push({ id: "assets", label: "Assets", items: index.corpus.items.filter((i) => i.kind === "asset" && match(i)) });
    }
    return out.filter((g) => g.items.length > 0);
  }, [index, q, entryFor, inRelease, inIt]); // eslint-disable-line react-hooks/exhaustive-deps

  const searching = q.trim() !== "";
  const sections = useMemo(() => (index ? sectionsFor(index) : []), [index, ui]);
  const folders = useMemo(() => folderOf(sections), [sections]);
  const contentAt = useApp((s) => s.contentAt);
  const place = useMemo(() => placeAt(sections, contentAt), [sections, contentAt]);

  const pins = (path: string) => {
    const n = open.get(normalizePath(path)) ?? 0;
    return n > 0 ? (
      <span className="nav__pins mono" aria-label={`${n} open comment${n === 1 ? "" : "s"}`}>
        {n}
      </span>
    ) : (
      <span className="nav__pins is-none" aria-hidden="true" />
    );
  };

  /** A thing's row; `tail` (its menu, or a grip while arranging) takes the place of its pencil. */
  const row = (i: IndexItem, tail?: React.ReactNode, attrs?: React.LiHTMLAttributes<HTMLLIElement>) => {
    const isHere = i.kind === "page" && normalizePath(i.id) === here;
    const entry = i.kind === "page" ? (entryFor.get(normalizePath(i.id)) ?? (i.gated ? undefined : settingsOf(i.id, i.title))) : undefined;
    const pending = !!unsaved[i.id] || (!!entry && !!unsaved[entry.id]);
    const place = searching ? folders.get(`${i.kind}-${i.id}`) : undefined;
    return (
      <li key={`${i.kind}-${i.id}`} {...attrs} className={`nav__row${attrs?.className ? ` ${attrs.className}` : ""}`}>
        <button type="button" className="nav__item" onPointerDown={() => prefetchContent(i)} onClick={() => openContent(i)} aria-current={isHere ? "page" : undefined}>
          <span className="nav__icon" aria-hidden="true">
            {ICON[i.kind]()}
          </span>
          <span className="nav__text">
            <span className="nav__title">{i.title}</span>
            <span className={`nav__detail${pending ? " is-pending" : ""}`}>
              {pending && <span className="nav__dot" aria-hidden="true" />}
              {pending ? "Unsaved" : i.kind === "page" ? i.id : (place ?? i.detail ?? i.id)}
            </span>
          </span>
          {i.kind === "page" && !tail && pins(i.id)}
        </button>
        {tail ??
          (entry && (
            <Tip text={`Edit ${entry.title}`}>
              {(tip) => (
                <button {...tip} type="button" className="icon-btn nav__edit" onPointerDown={() => prefetchContent(entry)} onClick={() => openContent(entry)}>
                  <Pencil size={14} />
                </button>
              )}
            </Tip>
          ))}
      </li>
    );
  };

  const releaseGroup = (
    <>
        {inRelease && (
          <section className="nav__group nav__group--release" aria-labelledby="nav-release">
            <h3 className="nav__label" id="nav-release">
              <span className="nav__rel">Changed in {releaseName}</span>
              <span className="nav__count">{rel.pages.length}</span>
            </h3>
            {rel.pages.length === 0 && (
              <p className="empty nav__hint">
                Pages this release changes or has comments on gather here. {canEdit ? "Editing a page adds it; to see one before you change it, add it on the canvas." : `Comment, or ask ${agent}, while it’s active.`}
              </p>
            )}
            {releaseRows.length > 0 && (
              <ul>
                {releaseRows.map((d) => {
                  const isHere = normalizePath(d.path) === here;
                  const tag = d.status ? STATUS_TAG[d.status] : "";
                  const title = d.page?.title ?? titleFromPath(d.path);
                  // A page already in the release opens its content as any other does.
                  const entry = d.status === "deleted" ? undefined : (entryFor.get(normalizePath(d.path)) ?? (d.page && !d.page.gated ? settingsOf(d.path, title) : undefined));
                  const pending = !!entry && !!unsaved[entry.id];
                  return (
                    <li key={d.path} className="nav__row">
                      <button type="button" className="nav__item" disabled={d.status === "deleted"} onClick={() => (d.page ? openContent(d.page) : openPage(d.path))} aria-current={isHere ? "page" : undefined}>
                        <span className="nav__icon" aria-hidden="true">
                          <PageIcon />
                        </span>
                        <span className="nav__text">
                          <span className="nav__title">{title}</span>
                          {tag && d.status && <span className={`tag mono tag--${d.status === "added" ? "ok" : "danger"}`}>{tag}</span>}
                          <span className={`nav__detail${pending ? " is-pending" : ""}`}>
                            {pending && <span className="nav__dot" aria-hidden="true" />}
                            {pending ? "Unsaved" : d.path}
                          </span>
                        </span>
                        {pins(d.path)}
                      </button>
                      {entry && (
                        <Tip text={`Edit ${entry.title}`}>
                          {(tip) => (
                            <button {...tip} type="button" className="icon-btn nav__edit" aria-label={`Edit ${entry.title}`} onPointerDown={() => prefetchContent(entry)} onClick={() => openContent(entry)}>
                              <Pencil size={14} />
                            </button>
                          )}
                        </Tip>
                      )}
                      {canEdit && d.kept && !d.status && !d.comments && (
                        <Tip text={`Take out of ${releaseName}`}>
                          {(tip) => (
                            <button {...tip} type="button" className="icon-btn nav__keep" aria-label={`Take ${title} out of ${releaseName}`} onClick={() => removeFromRelease([d.path])}>
                              <Minus size={14} />
                            </button>
                          )}
                        </Tip>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {/* Styles, components and shared content change every page that uses them: the review lists them. */}
            {rel.sitewide > 0 && (
              <div className="nav__sitewide">
                <p>
                  And {rel.sitewide} site-wide change{rel.sitewide === 1 ? "" : "s"}, such as styles or shared content, that no one page holds.
                </p>
                <button type="button" className="btn btn--mini" onClick={() => openRelease(scope)}>
                  See them in the review
                </button>
              </div>
            )}
          </section>
        )}
    </>
  );

  // The list's scroll survives a page change in the tab, at the same place:
  // a page opened from far down Pages lands with the row still under the pointer.
  const ready = !!index && !(inRelease && rel.loading);
  const listEl = useRef<HTMLDivElement>(null);
  const placeKey = searching ? null : contentAt.join("/");
  useEffect(() => {
    const keep = () => {
      const el = listEl.current;
      if (el && placeKey !== null) saveContentScroll(placeKey, el.scrollTop);
    };
    window.addEventListener("pagehide", keep);
    return () => window.removeEventListener("pagehide", keep);
  }, [placeKey]);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (!ready || restored.current) return;
    restored.current = true;
    const top = takeContentScroll(placeKey);
    if (top && listEl.current) listEl.current.scrollTop = top;
  }, [ready, placeKey]);

  // One loader for the whole list until both halves can show: what
  // was read last time shows at once, and a fresh read replaces it quietly.
  if (!index || (inRelease && rel.loading))
    return (
      <div className="nav">
        <div className="nav__list">
          <Loading label="Reading the site’s pages…" />
        </div>
      </div>
    );

  return (
    <div className="nav">
      <div className="nav__list" ref={listEl}>
        {!searching ? (
          <Browse place={place} sections={sections} row={row} releaseGroup={releaseGroup} />
        ) : (
          <>
            {releaseGroup}
            {groups.length === 0 && releaseRows.length === 0 && <p className="empty">Nothing matches “{q.trim()}”.</p>}
        {groups.map((g) => (
          <section key={g.id} className="nav__group" aria-labelledby={`nav-${g.id}`}>
            <h3 className="nav__label" id={`nav-${g.id}`}>
              {g.label}
              <span className="nav__count">{g.items.length}</span>
            </h3>
            <ul>
              {g.items.map((i) => row(i))}
            </ul>
          </section>
        ))}
          </>
        )}
        {index && !index.corpus && <p className="nav__note">This site keeps its words in its pages. To change one, comment on it and mention @{firstAgentName()}.</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- browse

type RowFn = (i: IndexItem, tail?: React.ReactNode, attrs?: React.LiHTMLAttributes<HTMLLIElement>) => React.ReactNode;

/** Every hand-made folder of a section with its trail, for Move to: "Proof points › Security". */
function allFolders(rows: Row[], trail: string[] = []): { id: string; name: string; trail: string; under: Set<string> }[] {
  const out: { id: string; name: string; trail: string; under: Set<string> }[] = [];
  for (const r of rows) {
    if (r.kind !== "folder" || !r.folder.hand) continue;
    const inner = allFolders(r.folder.rows, [...trail, r.folder.name]);
    out.push({ id: r.folder.id, name: r.folder.name, trail: trail.join(" › "), under: new Set([r.folder.id, ...inner.map((f) => f.id)]) }, ...inner);
  }
  return out;
}

/** Make a folder where you are, and name it in place. */
export function newFolder(place: Place): void {
  const sec = place.section;
  const id = folderId("New folder", allFolders(sec.rows).map((f) => f.id));
  const parent = place.folders.at(-1);
  arrangeContent([{ op: "folder", section: sec.id, id, name: "New folder", in: parent?.hand ? parent.id : null }]);
  store.set({ renamingFolder: id, arranging: false });
}

/** Content's own tools in the panel's head: Arrange inside a section, a new folder where folders are made by hand, else a new page; and search. */
export function ContentTools() {
  const index = useIndex();
  const at = useApp((s) => s.contentAt);
  const arranging = useApp((s) => s.arranging);
  const searching = useApp((s) => s.pageQuery.trim() !== "");
  const canEdit = useApp((s) => !!s.session?.user?.can.edit);
  const ui = useApp((s) => s.session?.ui?.content);
  const place = useMemo(() => (index ? placeAt(sectionsFor(index), at) : null), [index, at, ui]);
  const hand = !!place?.section.hand && !place.folders.some((f) => !f.hand);
  return (
    <>
      {canEdit && place && !searching && (
        <button type="button" className={`btn btn--mini sb__headbtn${arranging ? " btn--primary" : ""}`} onClick={() => store.set({ arranging: !arranging, renamingFolder: null })}>
          {arranging ? "Done" : "Arrange"}
        </button>
      )}
      <SearchToggle label="Find content" />
      {canEdit && place && hand ? (
        <Tip text="New folder" prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" onClick={() => newFolder(place)}>
              <FolderPlus />
            </button>
          )}
        </Tip>
      ) : (
        <Tip text="New page" prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" onClick={() => openPalette("newPage")}>
              <Plus />
            </button>
          )}
        </Tip>
      )}
    </>
  );
}

function RowMenu({ label, items, className = "icon-btn nav__edit nav__more", children = <More /> }: { label: string; items: MenuItem[]; className?: string; children?: React.ReactNode }) {
  const btn = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tip text={label}>
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el;
              tip.ref(el);
            }}
            type="button"
            className={className}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {children}
          </button>
        )}
      </Tip>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} label={label} items={items} />
    </>
  );
}

function FolderName({ section, id, name }: { section: string; id: string; name: string }) {
  const [value, setValue] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = value.trim().slice(0, 80);
    if (keep && next && next !== name) arrangeContent([{ op: "rename", section, id, name: next }]);
    store.set({ renamingFolder: null });
  };
  return (
    <input
      ref={input}
      className="nav__rename"
      value={value}
      aria-label="Folder name"
      maxLength={80}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") (e.stopPropagation(), finish(false));
      }}
    />
  );
}

type Drop = { before: number } | { into: string };

/** Content when nothing is being searched: its sections, or the things and folders where you are; arranged by hand. */
function Browse({ place, sections, row, releaseGroup }: { place: Place | null; sections: Section[]; row: RowFn; releaseGroup: React.ReactNode }) {
  const canEdit = useApp((s) => !!s.session?.user?.can.edit);
  const arranging = useApp((s) => s.arranging && !!place && canEdit);
  const renaming = useApp((s) => s.renamingFolder);
  const list = useRef<HTMLUListElement>(null);
  const [drag, setDrag] = useState<{ from: number; dy: number; drop: Drop | null } | null>(null);
  // Several picked while arranging, to move or drag together; only on the level you're on.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const levelKey = place ? [place.section.id, ...place.folders.map((f) => f.id)].join("/") : "";
  useEffect(() => setPicked(new Set()), [levelKey, arranging]);

  if (!place)
    return (
      <>
        {releaseGroup}
        <section className="nav__group" aria-label="Sections">
          <ul>
            {sections.map((s) => (
              <li key={s.id} className="nav__row">
                <button type="button" className="nav__item" onClick={() => goContent([s.id])}>
                  <span className="nav__icon" aria-hidden="true">
                    {SECTION_ICON[s.kind]()}
                  </span>
                  <span className="nav__text">
                    <span className="nav__title">{s.label}</span>
                    <span className="nav__detail nav__detail--count">{s.count}</span>
                  </span>
                  <span className="nav__chev" aria-hidden="true">
                    <ChevronRight />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </>
    );

  const sec = place.section;
  // Where you are, as an address: the section, then each folder gone into.
  const here = [sec.id, ...place.folders.map((f) => f.id)];
  const level = place.folders.at(-1)?.id ?? "";
  const inFolder = place.folders.at(-1);
  // Folders made by hand only where the section takes them, and never inside an address's folder.
  const hand = sec.hand && !place.folders.some((f) => !f.hand);
  const folders = hand ? allFolders(sec.rows) : [];
  const keys = place.rows.map(rowKey);

  // Where `moving` can go: never into a folder that's moving, or one inside it.
  const moveTo = (moving: string[], done: () => void = () => {}): MenuItem[] => {
    const under = new Set(moving.filter((k) => k.startsWith(FOLDER_KEY)).flatMap((k) => [...(folders.find((f) => f.id === k.slice(FOLDER_KEY.length))?.under ?? [])]));
    const targets = folders.filter((f) => f.id !== inFolder?.id && !under.has(f.id));
    const move = (to: string | null) => {
      arrangeContent([{ op: "move", section: sec.id, keys: moving, to }]);
      done();
    };
    return [
      { kind: "label", label: "Move to" },
      ...(inFolder ? [{ label: sec.label, sub: "Out of any folder", onSelect: () => move(null) } as MenuItem] : []),
      ...targets.map((f) => ({ label: f.name, sub: f.trail || undefined, icon: <FolderIcon />, onSelect: () => move(f.id) }) as MenuItem),
      {
        label: "New folder",
        icon: <FolderPlus />,
        onSelect: () => {
          const id = folderId("New folder", folders.map((f) => f.id));
          arrangeContent([
            { op: "folder", section: sec.id, id, name: "New folder", in: inFolder?.hand ? inFolder.id : null },
            { op: "move", section: sec.id, keys: moving, to: id },
          ]);
          store.set({ renamingFolder: id });
          done();
        },
      },
    ];
  };

  // Dragging by a grip: over a folder made by hand, into it; elsewhere, between rows.
  const startDrag = (e: React.PointerEvent, from: number) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const grip = e.currentTarget as HTMLElement;
    grip.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const scroller = list.current?.closest(".nav__list") as HTMLElement | null;
    const top0 = scroller?.scrollTop ?? 0;
    let drop: Drop | null = null;
    const move = (ev: PointerEvent) => {
      const items = [...(list.current?.children ?? [])] as HTMLElement[];
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        if (ev.clientY < box.top + 32) scroller.scrollTop -= 8;
        else if (ev.clientY > box.bottom - 32) scroller.scrollTop += 8;
      }
      drop = null;
      for (let i = 0; i < items.length; i++) {
        if (i === from) continue;
        const r = items[i]!.getBoundingClientRect();
        if (ev.clientY < r.top || ev.clientY > r.bottom) continue;
        const target = place.rows[i];
        const middle = ev.clientY > r.top + r.height * 0.25 && ev.clientY < r.bottom - r.height * 0.25;
        if (hand && middle && target?.kind === "folder" && target.folder.hand && !picked.has(rowKey(target))) drop = { into: target.folder.id };
        else drop = { before: ev.clientY < r.top + r.height / 2 ? i : i + 1 };
        break;
      }
      if (!drop && items.length) {
        const last = items[items.length - 1]!.getBoundingClientRect();
        if (ev.clientY > last.bottom) drop = { before: items.length };
        else if (ev.clientY < items[0]!.getBoundingClientRect().top) drop = { before: 0 };
      }
      setDrag({ from, dy: ev.clientY - y0 + ((scroller?.scrollTop ?? 0) - top0), drop });
    };
    const end = () => {
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", end);
      grip.removeEventListener("pointercancel", cancel);
      setDrag(null);
      const d = drop as Drop | null;
      if (!d) return;
      const key = keys[from]!;
      // A picked row drags everything picked with it, in the order they stand.
      const group = picked.has(key) ? keys.filter((k) => picked.has(k)) : [key];
      if ("into" in d) {
        const moving = group.filter((k) => k !== `${FOLDER_KEY}${d.into}`);
        if (moving.length) arrangeContent([{ op: "move", section: sec.id, keys: moving, to: d.into }]);
        if (group.length > 1) setPicked(new Set());
        return;
      }
      const at = keys.slice(0, d.before).filter((k) => !group.includes(k)).length;
      const next = keys.filter((k) => !group.includes(k));
      next.splice(at, 0, ...group);
      if (next.every((k, i) => k === keys[i])) return;
      arrangeContent([{ op: "order", section: sec.id, level, keys: next }]);
    };
    const cancel = () => {
      drop = null;
      end();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", cancel);
    setDrag({ from, dy: 0, drop: null });
  };

  const grip = (index: number, name: string) => (
    <button type="button" className="icon-btn nav__grip" aria-label={`Drag ${name}`} onPointerDown={(e) => startDrag(e, index)} onKeyDown={(e) => {
      // Up and down move it a place, for a keyboard (design brief: every drag has a key).
      const to = e.key === "ArrowUp" ? index - 1 : e.key === "ArrowDown" ? index + 1 : null;
      if (to === null || to < 0 || to >= keys.length) return;
      e.preventDefault();
      const next = [...keys];
      [next[index], next[to]] = [next[to]!, next[index]!];
      arrangeContent([{ op: "order", section: sec.id, level, keys: next }]);
    }}>
      <GripIcon />
    </button>
  );

  const toggle = (key: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (!n.delete(key)) n.add(key);
      return n;
    });
  const pick = (key: string, name: string) => {
    const on = picked.has(key);
    return (
      <button type="button" className={`icon-btn nav__pick${on ? " is-on" : ""}`} role="checkbox" aria-checked={on} aria-label={`Select ${name}`} onClick={() => toggle(key)}>
        {on ? <CircleCheck /> : <CircleIcon />}
      </button>
    );
  };
  const tools = (index: number, name: string) => (
    <>
      {pick(keys[index]!, name)}
      {grip(index, name)}
    </>
  );

  const rowAttrs = (index: number): React.LiHTMLAttributes<HTMLLIElement> => {
    const d = drag;
    const key = keys[index]!;
    const cls = [
      arranging && picked.has(key) ? "is-picked" : "",
      d?.from === index ? "is-dragging" : "",
      d?.drop && "before" in d.drop && d.drop.before === index ? "is-drop-before" : "",
      d?.drop && "before" in d.drop && d.drop.before === index + 1 && index === keys.length - 1 ? "is-drop-after" : "",
      d?.drop && "into" in d.drop && place.rows[index]?.kind === "folder" && (place.rows[index] as { folder: Folder }).folder.id === d.drop.into ? "is-drop-into" : "",
    ].filter(Boolean).join(" ");
    return {
      className: cls || undefined,
      style: d?.from === index ? { transform: `translateY(${d.dy}px)` } : undefined,
      // Shift-, Cmd- or Ctrl-click picks a row while arranging, as in Finder.
      onClickCapture: arranging
        ? (e: React.MouseEvent) => {
            if (!(e.shiftKey || e.metaKey || e.ctrlKey) || (e.target as HTMLElement).closest(".nav__pick, .nav__grip")) return;
            e.preventDefault();
            e.stopPropagation();
            toggle(key);
          }
        : undefined,
    };
  };

  const ordered = !!place.rows.length && keys.length > 1;
  const hasFolders = place.rows.some((r) => r.kind === "folder");
  return (
    <>
      {place.folders.length === 0 && sections.length === 1 && releaseGroup}
      <section className={`nav__group${arranging ? " is-arranging" : ""}${drag ? " is-dragging" : ""}`} aria-label={place.title}>
        <ul ref={list}>
          {place.rows.map((r: Row, index) => {
            const name = r.kind === "item" ? r.item.title : r.folder.name;
            if (r.kind === "item") {
              const tail = arranging ? tools(index, name) : canEdit && hand ? <RowMenu label={`${name}: more`} items={moveTo([r.item.id])} /> : undefined;
              return row(r.item, tail, rowAttrs(index));
            }
            const f = r.folder;
            const attrs = rowAttrs(index);
            return (
              <li key={`folder-${f.id}`} {...attrs} className={`nav__row${attrs.className ? ` ${attrs.className}` : ""}`}>
                {renaming === f.id ? (
                  <div className="nav__item">
                    <span className="nav__icon" aria-hidden="true">
                      <FolderIcon />
                    </span>
                    <FolderName section={sec.id} id={f.id} name={f.name} />
                  </div>
                ) : (
                  <button type="button" className="nav__item" onClick={() => goContent([...here, f.id])}>
                    <span className="nav__icon" aria-hidden="true">
                      <FolderIcon />
                    </span>
                    <span className="nav__text">
                      <span className="nav__title">{f.name}</span>
                      <span className="nav__detail nav__detail--count">{f.count}</span>
                    </span>
                    {!arranging && (
                      <span className="nav__chev" aria-hidden="true">
                        <ChevronRight />
                      </span>
                    )}
                  </button>
                )}
                {arranging
                  ? tools(index, name)
                  : canEdit &&
                    f.hand &&
                    renaming !== f.id && (
                      <RowMenu
                        label={`${f.name}: more`}
                        items={[
                          { label: "Rename", onSelect: () => store.set({ renamingFolder: f.id }) },
                          ...moveTo([`${FOLDER_KEY}${f.id}`]).slice(0, -1),
                          { kind: "separator" },
                          { label: "Delete folder", sub: f.count ? "What’s in it moves up a level" : undefined, destructive: true, onSelect: () => arrangeContent([{ op: "delete", section: sec.id, id: f.id }]) },
                        ]}
                      />
                    )}
              </li>
            );
          })}
        </ul>
        {place.rows.length === 0 && <p className="empty nav__hint">{hand ? "This folder is empty. Move things here from their menu, or drag them onto it while arranging." : "Nothing here."}</p>}
      </section>
      {arranging && picked.size > 0 ? (
        <div className="nav__arrange nav__picked" role="toolbar" aria-label="Selected">
          <p>{picked.size === 1 ? "One selected" : `${picked.size} selected`}. Drag one to move them all.</p>
          <div className="nav__pickbar">
            {hand && (
              <RowMenu label="Move selected" className="btn btn--mini" items={moveTo(keys.filter((k) => picked.has(k)), () => setPicked(new Set()))}>
                Move to
              </RowMenu>
            )}
            <button type="button" className="btn btn--mini" onClick={() => setPicked(new Set(keys))} disabled={picked.size === keys.length}>
              Select all
            </button>
            <button type="button" className="btn btn--mini" onClick={() => setPicked(new Set())}>
              Clear
            </button>
          </div>
        </div>
      ) : (
        arranging &&
        ordered && (
          <div className="nav__arrange">
            <p>Drag to reorder{hand ? ", or onto a folder to move into it" : ""}. Select several to move them together. Everyone sees this order.</p>
            <button type="button" className="btn btn--mini" onClick={() => arrangeContent([{ op: "order", section: sec.id, level, keys: null }])}>
              Sort A to Z
            </button>
          </div>
        )
      )}
      {!arranging && hasFolders && !hand && place.folders.length === 0 && (
        <p className="nav__note nav__note--quiet">{sec.kind === "pages" ? "Folders follow each page’s address." : "Folders follow where each file sits."}</p>
      )}
    </>
  );
}
