// The panel head's tools: what used to sit in rows under the head —
// the chat's search, sort and tags, Pages' search and New page — as icons
// beside the ellipsis and Close, so the list starts right under the head.
// Search is one bar for every panel: its icon brings it out full width where
// the rows were, focused; pressing the icon again (or Escape in the bar)
// puts it away and clears it, so no list is ever filtered by a bar you can't
// see. Sort and tags are menus (menus.md › pull-down buttons), each lifted
// while it changes the list.

import { useEffect, useMemo, useRef, useState } from "react";
import { markAllRead, openSettings } from "./actions.js";
import { panelFor } from "./panel-registry.js";
import { tagOptions, type SortOrder } from "./list.js";
import { useUnread } from "./pill.js";
import { store, useApp, type State } from "./store.js";
import { KIND_NAMES } from "./inbox.js";
import { CircleCheck, Close, FilterIcon, Search, SortIcon, Tag } from "./ui/icons.js";
import { Menu, Tip, type MenuItem } from "./ui/primitives.js";

type QueryKey = "query" | "pageQuery" | "alertQuery";

/** Which query a panel's bar edits. */
function queryKey(s: State): QueryKey | null {
  return (s.sidebarOpen && panelFor(s.view)?.find?.query) || null;
}

/** Put the bar away, its search cleared. */
export function closeFind(): void {
  store.set({ finding: false, query: "", pageQuery: "", alertQuery: "" });
}

export function SearchToggle({ label }: { label: string }) {
  const finding = useApp((s) => s.finding);
  return (
    <Tip text={finding ? "Close search" : label} prefer="bottom">
      {(tip) => (
        <button {...tip} type="button" className={`icon-btn${finding ? " is-on" : ""}`} aria-pressed={finding} aria-label={label} onClick={() => (finding ? closeFind() : store.set({ finding: true }))}>
          <Search />
        </button>
      )}
    </Tip>
  );
}

/** The one search bar, full width under the panel's head, for whichever panel is open. */
export function FindBar({ placeholder, label }: { placeholder: string; label: string }) {
  const finding = useApp((s) => s.finding);
  const key = useApp(queryKey);
  const value = useApp((s) => (key ? s[key] : ""));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (finding) input.current?.focus({ preventScroll: true });
  }, [finding]);
  if (!finding || !key) return null;
  return (
    <div className="sb__controls find-bar">
      <div className="search">
        <Search size={12} className="search__icon" />
        <input
          ref={input}
          type="search"
          className="input search__input"
          placeholder={placeholder}
          aria-label={label}
          value={value}
          onChange={(e) => store.set({ [key]: e.target.value } as Partial<State>)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // Escape in the bar puts the bar away, not the panel.
            e.preventDefault();
            e.stopPropagation();
            closeFind();
          }}
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
        />
        {value && (
          <button type="button" className="search__clear" aria-label="Clear search" onClick={() => (store.set({ [key]: "" } as Partial<State>), input.current?.focus())}>
            <Close size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

const SORTS: { id: SortOrder; label: string }[] = [
  { id: "oldest", label: "Oldest first" },
  { id: "newest", label: "Newest first" },
  { id: "user", label: "By person" },
];

/** An icon that opens a menu below it, lifted while `on`. */
function MenuButton({ label, on, icon, items }: { label: string; on: boolean; icon: React.ReactNode; items: MenuItem[] }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tip text={label} prefer="bottom">
        {(tip) => (
          <button
            {...tip}
            ref={(el) => {
              btn.current = el;
              tip.ref(el);
            }}
            type="button"
            className={`icon-btn${on ? " is-on" : ""}`}
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {icon}
          </button>
        )}
      </Tip>
      <Menu open={open} onClose={() => setOpen(false)} anchor={btn} label={label} items={items} />
    </>
  );
}

/** Resolved: one check beside search that turns the chat to what's
 *  resolved and back. Filled while it's on, as a resolved card's check is;
 *  no count, since what's resolved asks nothing of anyone. */
export function ResolvedToggle() {
  const on = useApp((s) => s.tab === "resolved");
  const label = on ? "Show open" : "Show resolved";
  return (
    <Tip text={label} prefer="bottom">
      {(tip) => (
        <button {...tip} type="button" className={`icon-btn icon-btn--resolved${on ? " is-on" : ""}`} aria-pressed={on} aria-label="Resolved" onClick={() => store.set({ tab: on ? "open" : "resolved" })}>
          <CircleCheck />
        </button>
      )}
    </Tip>
  );
}

/** Chat: resolved first, where it's seen, then search, sort and tags. */
export function ChatTools() {
  const sort = useApp((s) => s.sort);
  const tagFilter = useApp((s) => s.tagFilter);
  const threads = useApp((s) => s.threads);
  const known = useApp((s) => s.session?.tags);
  const tags = useMemo(() => tagOptions(threads, known ?? [], tagFilter), [threads, known, tagFilter]);
  const sortItems: MenuItem[] = [{ kind: "label", label: "Sort" }, ...SORTS.map((o) => ({ label: o.label, checked: sort === o.id, onSelect: () => store.set({ sort: o.id }) }))];
  const tagItems: MenuItem[] = [
    { kind: "label", label: "Show tags" },
    ...tags.map((name) => {
      const on = tagFilter.includes(name);
      return { label: name, checked: on, onSelect: () => store.set({ tagFilter: on ? tagFilter.filter((t) => t !== name) : [...tagFilter, name] }) };
    }),
    ...(tagFilter.length > 0 ? [{ kind: "separator" } as const, { label: "Show all", onSelect: () => store.set({ tagFilter: [] }) }] : []),
  ];
  return (
    <>
      <ResolvedToggle />
      <SearchToggle label="Search messages" />
      <MenuButton label="Sort" on={sort !== "oldest"} icon={<SortIcon />} items={sortItems} />
      {tags.length > 0 && <MenuButton label={tagFilter.length > 0 ? `Tags, ${tagFilter.length} shown` : "Tags"} on={tagFilter.length > 0} icon={<Tag />} items={tagItems} />}
    </>
  );
}

/** Inbox: Mark all as read while anything is unread (it once sat in a footer of its own), search, and a filter by kind that ends in Notification settings. */
export function AlertsTools() {
  const { items } = useUnread();
  const read = useApp((s) => s.read);
  const kind = useApp((s) => s.alertKind);
  const anyUnread = items.some((n) => !read.includes(n.id));
  // Only the kinds the Inbox holds, in the menu's order; the chosen one stays while it's empty.
  const kinds = (Object.keys(KIND_NAMES) as (keyof typeof KIND_NAMES)[]).filter((k) => k === kind || items.some((n) => n.kind === k));
  const filterItems: MenuItem[] = [
    { kind: "label", label: "Show" },
    { label: "All", checked: kind === null, onSelect: () => store.set({ alertKind: null }) },
    ...kinds.map((k) => ({ label: KIND_NAMES[k], checked: kind === k, onSelect: () => store.set({ alertKind: k }) })),
    { kind: "separator" },
    { label: "Notification settings", onSelect: () => openSettings({ sub: "notifications" }) },
  ];
  return (
    <>
      {anyUnread && (
        <button type="button" className="btn btn--mini sb__headbtn" onClick={markAllRead}>
          Mark all as read
        </button>
      )}
      <SearchToggle label="Search the Inbox" />
      <MenuButton label={kind ? `Filter, ${KIND_NAMES[kind].toLowerCase()} shown` : "Filter"} on={kind !== null} icon={<FilterIcon />} items={filterItems} />
    </>
  );
}
