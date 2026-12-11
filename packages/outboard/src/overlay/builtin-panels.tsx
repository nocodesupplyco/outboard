// Outboard's own five panels, registered as a site's own would be,
// by the handles outboard.json's `ui.tabs` names them with:
// Chat (the release's messages, or a thread in their place), Content (the
// navigator, or an entry in the editor), Search (⌘K, not on a phone's pill:
// it opens from Settings there), Inbox (notifications, or one in full)
// and Settings. Imported once, by index.tsx, before the overlay renders.

import { markSeen, setSidebar } from "./actions.js";
import { tabOf } from "../server/threads.js";
import { ContentHead, ContentTools, Navigator } from "./content.js";
import { AlertView, NotificationsView } from "./inbox.js";
import { EntryEditor, SettingsView } from "./lazy.js";
import { SearchView } from "./palette.js";
import { AlertsTools, ChatTools } from "./panel-tools.js";
import { registerPanel, type PanelBodyProps } from "./panel-registry.js";
import { useUnread } from "./pill.js";
import { ListView } from "./sidebar.js";
import { store, useApp, type State, type View } from "./store.js";
import { ThreadView } from "./thread.js";
import { ChatIcon, FileIcon, Gear, Search, Tray } from "./ui/icons.js";

/** The thread a view shows: the release's, or general feedback's when opened from the inbox. */
function threadOf(s: Pick<State, "threads" | "mainThreads">, view: View) {
  if (view.kind !== "thread") return undefined;
  return s.threads.find((t) => t.id === view.id) ?? (view.from ? s.mainThreads.find((t) => t.id === view.id) : undefined);
}

function ChatBody({ view, layout }: PanelBodyProps) {
  const thread = useApp((s) => threadOf(s, view));
  return thread ? <ThreadView thread={thread} /> : <ListView layout={layout} />;
}

registerPanel({
  id: "chat",
  key: "M",
  label: "Chat",
  icon: () => <ChatIcon />,
  useTip: (open, name) => (open ? `Hide ${name.toLowerCase()}` : name),
  // The Open tab's own count: review items read in the inbox, and queued work waits on an agent.
  useBadge: () => useApp((s) => s.threads.filter((t) => !t.review && tabOf(t) === "open").length),
  owns: ["list", "thread"],
  open: (current, ownsNow) => (ownsNow ? current : { kind: "list" }),
  isHome: (view) => view.kind === "list" || (view.kind === "thread" && !threadOf(store.get(), view)),
  // Resolved shown, the head says so: the filled check beside search is the way back.
  useTitle: (name) => (useApp((s) => s.tab) === "resolved" ? "Resolved" : name),
  Tools: ChatTools,
  find: { placeholder: "Search messages", label: "Search messages by number, @name or text", query: "query" },
  Body: ChatBody,
});

registerPanel({
  id: "content",
  key: "P",
  label: "Content",
  icon: () => <FileIcon />,
  owns: ["content", "entry"],
  open: (current, ownsNow) => (ownsNow ? current : { kind: "content" }),
  isHome: (view) => view.kind === "content",
  useTitle: (name) => <ContentHead name={name} onClose={() => setSidebar(false)} />,
  Tools: ContentTools,
  find: { placeholder: "Find content", label: "Find a page or any content", query: "pageQuery" },
  Body: ({ view }) => (view.kind === "entry" ? <EntryEditor key={view.id} id={view.id} /> : <Navigator />),
});

registerPanel({
  id: "search",
  label: "Search",
  icon: () => <Search />,
  keys: "Meta+K Control+K",
  wideOnly: true,
  owns: ["search"],
  open: () => ({ kind: "search" }),
  opening: { palette: "search" },
  isHome: () => true,
  useTitle: (name) => (useApp((s) => s.palette) === "newPage" ? "New page" : name),
  Body: SearchView,
});

registerPanel({
  id: "inbox",
  key: "I",
  label: "Inbox",
  icon: () => <Tray />,
  useTip: (_open, name) => {
    const { unread } = useUnread();
    return unread > 0 ? `${name}, ${unread} unread` : name;
  },
  useBadge: () => useUnread().unread,
  owns: ["alerts", "alert"],
  open: () => ({ kind: "alerts" }),
  onOpen: markSeen,
  isHome: (view) => view.kind === "alerts",
  useTitle: (name) => name,
  useCount: () => {
    const { unread } = useUnread();
    return unread > 0 ? `${unread} new` : "";
  },
  Tools: AlertsTools,
  find: { placeholder: "Search the Inbox", label: "Search the Inbox", query: "alertQuery" },
  escapeCloses: (view) => view.kind === "alerts",
  Body: ({ view }) => (view.kind === "alert" ? <AlertView id={view.id} /> : <NotificationsView />),
});

registerPanel({
  id: "settings",
  key: "S",
  label: "Settings",
  icon: () => <Gear />,
  owns: ["settings"],
  open: () => ({ kind: "settings" }),
  isHome: (view) => view.kind === "settings" && !view.sub,
  useTitle: (name) => name,
  escapeCloses: (view) => view.kind === "settings" && !view.sub,
  Body: ({ layout, splitPossible }) => <SettingsView layout={layout} splitPossible={splitPossible} />,
});
