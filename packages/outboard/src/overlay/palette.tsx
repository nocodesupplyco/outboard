// Search (contracts §6): ⌘K, or the pill's search
// button. One field over everything — actions (New page, New release,
// comment here), the drafts to switch between, the site's pages, and on a
// corpus site its entries, globals, claims and assets — matched as you type,
// then everywhere the words appear in the content ("find everywhere we say
// X"). Clicking around the site stays the main way to a page; this is the
// second way, and the way to the actions.
//
// A panel in the dock like Pages and Comments, under the release
// row, so what it opens and the page it starts are plainly in that release.
// A combobox over a listbox (the field keeps focus, ↑ ↓ move the active
// row, Return opens it). "New page…" turns the same field into the page's
// path (new-page flow).

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { IndexItem, SearchHit } from "../server/types.js";
import { announce, apiBase, flash, getApi, navigateTo, openSettings, setMode, setSidebar, switchRelease } from "./actions.js";
import { openContent, openNavigator } from "./content.js";
import { openRelease } from "./release.js";
import { QA_CHECKS } from "./qa.js";
import { isCompact, useEscape, useViewport } from "./layers.js";
import { normalizePath } from "./list.js";
import { pagePath } from "./page.js";
import { GENERAL_NAME } from "./format.js";
import { store, useApp } from "./store.js";
import { Loading } from "./ui/primitives.js";
import { useIndex } from "./index-cache.js";
import { siteCommands, sitePages, useSiteExtensions } from "./site-extend.js";
import { ranked, score } from "./rank.js";
import { BranchIcon, Check, ChevronLeft, Close, ChecksIcon, Gear, Robot, UserIcon, UsersIcon, CommentAdd, DiffIcon, GlobeIcon, ImageIcon, PageIcon, PlugIcon, Plus, TaskIcon, QuoteIcon, ReturnKey, Search, StackIcon, TextIcon } from "./ui/icons.js";

interface Row {
  key: string;
  icon: ReactNode;
  title: string;
  detail?: string;
  /** The detail is a path: mono, in its own case, as the Pages panel shows it. */
  path?: boolean;
  /** A snippet with the match marked. */
  snippet?: { text: string; match: [number, number] };
  hint: string;
  checked?: boolean;
  /** Other words people use for an action ("Add page" for New page), matched like its title. */
  keywords?: string[];
  run: () => void;
}

interface Section {
  id: string;
  label: string;
  rows: Row[];
}

// ---------------------------------------------------------------- open and close

/** Search in the dock, or its New page step. */
export function openPalette(mode: "search" | "newPage" = "search"): void {
  store.set({ palette: mode, view: { kind: "search" }, popover: null });
  setSidebar(true);
}

/** Close the search panel (what a row opens next takes the dock's place). */
export function closePalette(): void {
  if (store.get().view.kind === "search") setSidebar(false);
  else store.set({ palette: null });
}

/** ⌘K / Ctrl+K from anywhere: the top window and the framed site alike. */
export function onPaletteKey(e: KeyboardEvent): void {
  if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
  e.preventDefault();
  e.stopPropagation();
  const s = store.get();
  if (s.sidebarOpen && s.view.kind === "search") closePalette();
  else openPalette();
}

// ---------------------------------------------------------------- matching

// Matching lives in rank.ts, shared with the page picker in a button's bar.
export { score } from "./rank.js";

/** A path someone typed for a new page: `/careers`, `/blog/launch`. Null when it can't be one. */
export function cleanNewPath(raw: string): string | null {
  let p = raw.trim().toLowerCase().replace(/\s+/g, "-");
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/{2,}/g, "/").replace(/\/$/, "");
  if (p === "" || p === "/") return null;
  return /^(\/[a-z0-9][a-z0-9._-]*)+$/.test(p) ? p : null;
}

const KIND_ICON: Record<IndexItem["kind"], () => ReactNode> = {
  page: () => <PageIcon />,
  entry: () => <StackIcon />,
  global: () => <GlobeIcon />,
  claim: () => <QuoteIcon />,
  asset: () => <ImageIcon />,
};

function openItem(item: IndexItem): void {
  closePalette();
  if (item.kind === "page") navigateTo(item.path ?? item.id);
  else openContent(item);
}

// ---------------------------------------------------------------- component

export function SearchView() {
  const mode = useApp((s) => s.palette) ?? "search";
  const session = useApp((s) => s.session);
  const commenting = useApp((s) => s.mode === "commenting");
  const compact = isCompact(useViewport());
  const [q, setQ] = useState("");
  // Shown at once from what was last read; a fresh read each time it opens.
  const index = useIndex();
  const [hits, setHits] = useState<{ q: string; hits: SearchHit[] } | null>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();
  const open = true;

  // Fresh each time it opens.
  useEffect(() => {
    if (!open) return;
    setQ(mode === "newPage" ? "/" : "");
    setHits(null);
    setActive(0);
  }, [open, mode]);

  useLayoutEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open, mode]);

  // Words in the content: asked of the server once typing pauses.
  useEffect(() => {
    if (mode !== "search") return;
    const query = q.trim();
    if (query.length < 2) {
      setHits(null);
      return;
    }
    // An answer for words since typed over, or after the palette closed, is dropped.
    let stale = false;
    const t = setTimeout(() => {
      getApi()
        .search(query)
        .then((res) => !stale && setHits(res))
        .catch(() => !stale && setHits(null));
    }, 180);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [q, mode]);

  useEscape(open, () => {
    if (mode === "newPage") openPalette("search");
    else closePalette();
  });

  // Everything here happens in the release the dock shows.
  const releaseName = session?.release && !session.release.published ? session.release.name : GENERAL_NAME;
  const where = `“${releaseName}”`;
  const extensions = useSiteExtensions();
  const sections = useMemo<Section[]>(() => {
    if (!open || !session) return [];
    const here = normalizePath(pagePath());
    if (mode === "newPage") {
      const path = cleanNewPath(q);
      const exists = path && index?.pages.some((p) => normalizePath(p.id) === path);
      const rows: Row[] = [];
      if (path && exists) rows.push({ key: "exists", icon: <PageIcon />, title: `${path} already exists`, detail: "Open it instead", hint: "Go to page", run: () => (closePalette(), navigateTo(path)) });
      else if (path) rows.push({ key: "create", icon: <Plus />, title: `Start ${path}`, detail: `A blank page in ${where}, with a composer to describe it`, hint: "Start", run: () => (closePalette(), startNewPage(path)) });
      return [{ id: "new", label: "New page", rows }];
    }
    const query = q.trim();
    const out: Section[] = [];

    const actions: Row[] = [
      { key: "a-new-page", icon: <Plus />, title: "New page…", keywords: ["Add page", "Create page", "Make a page", "Blank page"], detail: `Start a page in ${where} from a description`, hint: "Choose", run: () => openPalette("newPage") },
      ...(session.release && !session.release.published ? [{ key: "a-review", icon: <DiffIcon />, title: "Review release", keywords: ["Publish", "Go live", "Ship", "Changes", "Diff"], detail: `What changed in “${session.release.name}”, and Publish`, hint: "Open", run: () => (closePalette(), openRelease(session.scope)) }] : []),
      ...(session.user.can?.edit ? [{ key: "a-new-release", icon: <BranchIcon />, title: "New release…", keywords: ["Add release", "Create release", "Start release", "New draft", "Branch"], detail: "Changes reviewed together, published as one", hint: "Choose", run: () => (closePalette(), store.set({ modal: { kind: "newRelease" } })) }] : []),
      ...(session.user.can?.agent !== "none" ? [{ key: "a-qa", icon: <ChecksIcon />, title: "Check for problems…", keywords: ["QA", "Proofread", "Spelling", "Broken links", "Audit"], detail: `QA: ${QA_CHECKS}`, hint: "Choose", run: () => (closePalette(), store.set({ popover: "qa" })) }] : []),
      { key: "a-browse", icon: <StackIcon />, title: "Browse content", keywords: ["All pages", "Find page", "Collections", "Site map"], detail: index?.corpus ? "Pages, collections, claims and assets" : "Every page on the site", hint: "Open", run: () => (closePalette(), openNavigator()) },
      commenting
        ? { key: "a-stop", icon: <CommentAdd />, title: "Stop commenting", keywords: ["Done commenting", "Exit comment mode"], hint: "Run", run: () => (closePalette(), setMode("idle")) }
        : { key: "a-comment", icon: <CommentAdd />, title: "Comment on this page", keywords: ["Add comment", "Leave comment", "Feedback", "Annotate", "Pin"], detail: "Click anything to pin a comment", hint: "Run", run: () => (closePalette(), setMode("commenting")) },
    ];
    // Settings' pages, found by name only: the list with no query stays the everyday actions.
    const settingsRows: Row[] = [
        { key: "s-agents", icon: <Robot />, title: "Agents", keywords: ["Settings", "Mention", "@mention", "Add agent", "Claude", "Instructions", "Bots"], detail: "Who people can @mention, and their instructions", hint: "Open", run: () => openSettings({ sub: "agents" }) },
        ...(session.user.can?.manage ? [{ key: "s-users", icon: <UsersIcon />, title: "People", keywords: ["Settings", "Users", "Team", "Invite", "Add person", "Roles", "Admin", "Editor"], detail: "Who can sign in, and their roles", hint: "Open", run: () => openSettings({ sub: "users" }) }] : []),
        { key: "s-profile", icon: <UserIcon />, title: "Profile", keywords: ["Settings", "My name", "Picture", "Avatar", "Photo", "Account", "Sign out"], detail: "Your name and picture", hint: "Open", run: () => openSettings({ sub: "profile" }) },
        { key: "s-tasks", icon: <TaskIcon />, title: "Tasks", keywords: ["Settings", "Prompts", "System prompts", "QA prompt", "Proofreading", "Auto-tagging", "Tags", "Run now", "Audit"], detail: "Work an agent does from saved words", hint: "Open", run: () => openSettings({ sub: "tasks" }) },
        { key: "s-mcp", icon: <PlugIcon />, title: "Connect your AI", keywords: ["Settings", "Tools", "MCP", "Connect MCP", "Claude", "ChatGPT", "Connector", "Claude Code", "Codex", "Cursor", "Token", "Key"], detail: "Work Outboard from Claude, ChatGPT or a coding agent", hint: "Open", run: () => openSettings({ sub: "mcp" }) },
        // The site's own pages, as Settings lists them.
        ...sitePages.filter((p) => p.everyone || session.user.can?.manage).map((p) => ({ key: `s-site-${p.id}`, icon: p.icon ?? <StackIcon />, title: p.label, keywords: ["Settings", session.site.name], detail: p.detail ?? `${session.site.name} settings`, hint: "Open", run: () => openSettings({ sub: "site", id: p.id }) })),
        { key: "s-settings", icon: <Gear />, title: "Settings", keywords: ["Preferences", "Appearance", "Layout", "Text size", "Sign out"], detail: "Appearance, users, tools and your account", hint: "Open", run: () => openSettings() },
    ];
    const matches = (a: Row) => score({ title: a.title, id: a.key, ...(a.detail ? { detail: a.detail } : {}) }, query) >= 1 || a.keywords?.some((k) => score({ title: k, id: "" }, query) >= 1);
    const matchedActions = query ? actions.filter(matches) : actions;
    if (matchedActions.length) out.push({ id: "actions", label: "Actions", rows: matchedActions });
    // The site's own commands, under its name, offered where its code says.
    const offered = (when?: () => boolean) => {
      try {
        return !when || when();
      } catch (e) {
        console.error("[outboard] A command's when() in outboard/mods/ failed:", e);
        return false;
      }
    };
    const siteRows: Row[] = siteCommands
      .filter((c) => offered(c.when))
      .map((c) => ({
        key: `c-${c.id}`,
        icon: c.icon ?? <StackIcon />,
        title: c.label,
        ...(c.detail ? { detail: c.detail } : {}),
        keywords: c.keywords ?? [],
        hint: "Run",
        run: () => {
          closePalette();
          void Promise.resolve()
            .then(c.run)
            .catch((e: unknown) => {
              console.error(`[outboard] The ${c.id} command in outboard/mods/ failed:`, e);
              flash(`${c.label} didn’t work: ${e instanceof Error ? e.message : String(e)}`, "problem");
            });
        },
      }));
    const matchedSite = query ? siteRows.filter(matches) : siteRows;
    if (matchedSite.length) out.push({ id: "site", label: session.site.name || "Site", rows: matchedSite });
    const matchedSettings = query ? settingsRows.filter(matches) : [];
    if (matchedSettings.length) out.push({ id: "settings", label: "Settings", rows: matchedSettings });

    // Releases: general updates and every release, the active one checked;
    // two with one name are told apart by who started them.
    const named = new Map<string, number>();
    for (const r of session.releases) named.set(r.name, (named.get(r.name) ?? 0) + 1);
    const starter = (handle: string) => session.users.find((u) => u.handle === handle)?.name ?? handle;
    const drafts = [{ slug: "main", name: GENERAL_NAME, by: "" }, ...session.releases.filter((r) => !r.published).map((r) => ({ slug: r.slug, name: r.name, by: (named.get(r.name) ?? 0) > 1 ? `Started by ${starter(r.createdBy)} · ${r.slug}` : "" }))];
    const draftRows = (query ? ranked(drafts.map((d) => ({ ...d, id: d.slug, title: d.name })), query, 5) : drafts.length > 1 ? drafts.map((d) => ({ ...d, id: d.slug, title: d.name })) : []).map<Row>((d) => ({
      key: `d-${d.slug}`,
      icon: <BranchIcon />,
      title: d.title,
      detail: d.slug === session.scope ? "Active" : d.by || "Switch to this release",
      hint: d.slug === session.scope ? "Active" : "Switch",
      checked: d.slug === session.scope,
      run: () => {
        closePalette();
        if (d.slug !== session.scope) void switchRelease(d.slug);
      },
    }));
    if (draftRows.length) out.push({ id: "drafts", label: "Releases", rows: draftRows });

    const pages = index?.pages ?? [];
    const pageRows = ranked(pages, query, query ? 6 : 8).map<Row>((p) => ({
      key: `p-${p.id}`,
      icon: <PageIcon />,
      title: p.title,
      detail: p.id,
      path: true,
      hint: normalizePath(p.id) === here ? "This page" : "Go to page",
      run: () => openItem(p),
    }));
    if (pageRows.length) out.push({ id: "pages", label: "Pages", rows: pageRows });

    if (query && index?.corpus) {
      const items = index.corpus.items;
      const group = (id: string, label: string, kinds: IndexItem["kind"][], limit: number) => {
        const rows = ranked(
          items.filter((i) => kinds.includes(i.kind)),
          query,
          limit,
        ).map<Row>((i) => ({ key: `${i.kind}-${i.id}`, icon: KIND_ICON[i.kind](), title: i.title, ...(i.detail ? { detail: i.detail } : {}), hint: "Open", run: () => openItem(i) }));
        if (rows.length) out.push({ id, label, rows });
      };
      group("content", "Content", ["entry", "global"], 6);
      group("claims", "Claims", ["claim"], 4);
      group("assets", "Assets", ["asset"], 4);
    }

    // Everywhere the words appear, beyond the titles already listed.
    if (query.length >= 2 && hits && hits.q === query && hits.hits.length > 0) {
      const rows = hits.hits.slice(0, 12).map<Row>((h) => ({
        key: `t-${h.kind}-${h.id}`,
        icon: h.kind === "page" ? <TextIcon /> : KIND_ICON[h.kind](),
        title: h.title,
        detail: h.kind === "page" ? h.id : (h.detail ?? h.id),
        snippet: { text: h.snippet, match: h.match },
        hint: h.kind === "page" ? "Show" : "Open",
        run: () => {
          closePalette();
          // A text fragment scrolls to the words and marks them, where the browser supports it.
          if (h.kind === "page") navigateTo(`${h.id}#:~:text=${encodeURIComponent(query)}`);
          else openContent(h);
        },
      }));
      out.push({ id: "text", label: `Everywhere it says “${query}”`, rows });
    }
    return out;
  }, [open, mode, q, index, hits, session, commenting, where, extensions]);

  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  // VoiceOver hears how much matched once typing pauses.
  useEffect(() => {
    if (!open || mode !== "search" || !q.trim()) return;
    const t = setTimeout(() => announce(rows.length === 0 ? "No results." : `${rows.length} result${rows.length === 1 ? "" : "s"}.`), 700);
    return () => clearTimeout(t);
  }, [rows.length, q, open, mode]);
  useEffect(() => {
    setActive((a) => Math.min(a, Math.max(0, rows.length - 1)));
  }, [rows.length]);
  useEffect(() => {
    setActive(0);
  }, [q]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!session) return null;

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || (e.key === "n" && e.ctrlKey)) {
      e.preventDefault();
      setActive((a) => (rows.length ? (a + 1) % rows.length : 0));
    } else if (e.key === "ArrowUp" || (e.key === "p" && e.ctrlKey)) {
      e.preventDefault();
      setActive((a) => (rows.length ? (a - 1 + rows.length) % rows.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      rows[active]?.run();
    } else if (e.key === "Backspace" && mode === "newPage" && (q === "" || q === "/")) {
      e.preventDefault();
      openPalette("search");
    }
  };

  const optionId = (i: number) => `${listId}-o${i}`;
  let n = -1;
  const loadingPages = !index;
  const placeholder = mode === "newPage" ? "/new-page" : index?.corpus ? "Search pages, content and actions" : "Search pages and actions";

  return (
    <div className="find">
      <div className="sb__controls">
        {mode === "newPage" && (
          <button type="button" className="icon-btn" onClick={() => openPalette("search")} aria-label="Back to Search">
            <ChevronLeft />
          </button>
        )}
        <div className="search">
          {mode === "newPage" ? <PageIcon size={12} className="search__icon" /> : <Search size={12} className="search__icon" />}
          <input
            ref={input}
            className="input search__input"
            type="text"
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={listId}
            aria-activedescendant={rows.length ? optionId(active) : undefined}
            aria-autocomplete="list"
            aria-label={mode === "newPage" ? "The new page’s path" : "Search"}
            placeholder={placeholder}
            value={q}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            enterKeyHint={mode === "newPage" ? "go" : "search"}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
          />
          {mode === "search" && q && (
            <button type="button" className="search__clear" aria-label="Clear search" onClick={() => (setQ(""), input.current?.focus())}>
              <Close size={12} />
            </button>
          )}
        </div>
      </div>
      {mode === "newPage" && (
        <p className="palette__help">
          Type its path, like /careers, then describe it on the blank page. It starts in <strong>{releaseName}</strong> and goes live when that publishes.
        </p>
      )}
      <div ref={list} className="palette__list" role="listbox" id={listId} aria-label="Results">
        {sections.map((s) => (
          <div key={s.id} role="group" aria-labelledby={`${listId}-${s.id}`} className="palette__group">
            <div className="palette__section" id={`${listId}-${s.id}`} role="presentation">
              {s.label}
            </div>
            {s.rows.map((r) => {
              n++;
              const i = n;
              const on = i === active;
              return (
                <div key={r.key} id={optionId(i)} data-row={i} role="option" aria-selected={on} className={`item${on ? " is-active" : ""}`} onPointerMove={() => !on && setActive(i)} onClick={() => r.run()}>
                  <span className="item__icon" aria-hidden="true">
                    {r.icon}
                  </span>
                  <span className="item__text">
                    <span className="item__title">{r.title}</span>
                    {r.snippet ? (
                      <span className="item__snippet">
                        {r.snippet.text.slice(0, r.snippet.match[0])}
                        <mark>{r.snippet.text.slice(r.snippet.match[0], r.snippet.match[1])}</mark>
                        {r.snippet.text.slice(r.snippet.match[1])}
                      </span>
                    ) : (
                      r.detail && <span className={`item__detail${r.path ? " is-path" : ""}`}>{r.detail}</span>
                    )}
                  </span>
                  {r.checked && <Check size={12} className="item__check" />}
                  {on && !compact && (
                    <span className="item__hint" aria-hidden="true">
                      {r.hint}
                      <ReturnKey size={12} />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {rows.length === 0 && mode !== "newPage" && loadingPages ? (
          <Loading label="Reading the site’s pages…" />
        ) : rows.length === 0 ? (
          <p className="palette__empty" role="status">
            {mode === "newPage" ? "A path is lowercase words joined by hyphens, like /spring-menu." : `Nothing matches “${q.trim()}”.`}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** The new-page flow's first step: the blank page at its path, in the site's shell. */
export function startNewPage(path: string): void {
  navigateTo(`${apiBase()}/new?path=${encodeURIComponent(path)}`);
}
