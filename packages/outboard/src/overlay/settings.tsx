// Settings: a panel in the dock, opened by the pill's gear. How
// this browser draws Outboard (Appearance: layout, side, text size), the site's
// theme for everyone (an admin's page), the site,
// Claude Code's command and who you are, each group under a line — and two pages for what the whole site shares, saved to
// outboard.json in the repository: the agents people can @mention, and the
// tasks — saved words an agent is sent, with Outboard's built-in
// prompts (QA's proofreading, the auto-tagger) among them. Everyone signed in
// reads them; a role that manages Outboard changes them. A save shows at once
// (the mention list has the new agent the moment Save is pressed) and the
// commit follows in the background; if it fails, the panel goes back to
// what the repository holds and says why.

import { defaultAgent } from "../server/threads.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { BlockEditor } from "./editor/BlockEditor.js";
import type { Mentionable } from "./mentions.js";
import { AGENT_ICONS, type AgentConfig, type EditableSettings, type PromptId, type TaskConfig, type Thread, type UserEntry } from "../server/types.js";
import type { SkillsView } from "../server/types.js";
import { allThemes, pickTheme, settingShown, setThemeSetting, useTheme, useThemeSettings } from "./themes/index.js";
import { describeTrigger, sameTrigger, TRIGGERS, type TaskEvent, type Trigger } from "../server/triggers.js";
import { dayIn, describeSchedule, MAX_INTERVAL, nextSlot, parseSchedule, sameSchedule, upcomingSlots, type Schedule } from "../server/schedule.js";
import { draftMessage, flash, getApi, handleChanged, muteKind, openSettings, openThread, pickTextSize, runTask, setPrefs, setSidebar, signOut, togglePanel } from "./actions.js";
import { usePill } from "./panel-registry.js";
import { KIND_DETAIL, KIND_ICON, KIND_NAMES } from "./inbox.js";
import { isCompact, useCoarse, useEscape, useScrollEdges, useViewport } from "./layers.js";
import { openPalette } from "./palette.js";
import { TEXT_SIZES } from "./scale.js";
import { store, useApp } from "./store.js";
import { addToClaude } from "./connect.js";
import { MINIMIZE_KEY, setMinimized } from "./minimize.js";
import { ArrowLeft, ArrowRight, ArrowUpRight, Bubble, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, CornerIcon, DropletIcon, EventIcon, LayoutIcon, LinkIcon, MailIcon, MoonIcon, PageIcon, PaletteIcon, PlugIcon, Plus, PromptIcon, ResetIcon, Robot, RulerIcon, SchemeIcon, Search, SettingIcon, SignOut, SkillsIcon, StackIcon, SunIcon, TaskIcon, TextIcon, Trash, Tray, UserIcon, UsersIcon } from "./ui/icons.js";
import { cancelled, canSavePasskey, savePasskeyHere } from "./passkey.js";
import { peer, publishTime, relativeTime } from "./format.js";
import type { PasskeyInfo } from "./api.js";
import { AgentGlyph, Face } from "./face.js";
import { Loading, Menu, Tip } from "./ui/primitives.js";
import { SelectField, Switch } from "./fields.js";
import { ApiError } from "./api.js";
import { SiteBoundary, sitePages, useSiteExtensions, type SitePage } from "./site-extend.js";

type Layout = "split" | "floating" | "sheet";

/** The built-in tasks: Outboard's prompts, in Settings' words — what
 *  each is for and when it runs. A prompt with a `description` edits, on its
 *  page, the line people read about it too. Their ids sit beside the
 *  site's own tasks' in the URL, prefixed so neither can take the other's. */
const PROMPTS: { id: PromptId; title: string; when: string; detail: string; description?: PromptId }[] = [
  { id: "qa", title: "QA", when: "When someone runs QA", detail: "What the QA sheet says it checks, and what it reports as spelling and grammar", description: "qaDescription" },
  { id: "tagging", title: "Auto-tagging", when: "When a comment is posted", detail: "How new comments get their tags" },
  { id: "rewrites", title: "Suggested rewrites", when: "When someone presses Suggest in Edit mode", detail: "How Suggest writes other ways to say the words being edited" },
];
const BUILT_IN = "built-in:";

// ------------------------------------------------------------- data

let loading: Promise<void> | null = null;

/** Read the settings once per open of the panel; what's shown meanwhile is the last read. */
function loadSettings(): Promise<void> {
  loading ??= getApi()
    .settings()
    .then((s) => store.set({ settings: s }))
    .catch(() => undefined)
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Saves go one after another, in the order pressed, as the commits will. */
let queue: Promise<unknown> = Promise.resolve();

function save(next: EditableSettings, patch: Parameters<ReturnType<typeof getApi>["saveSettings"]>[0], done: string, renamed?: [from: string, to: string]): void {
  // Shown at once: the panel, and the mention list and faces, which read the session's agents.
  const s = store.get();
  const runtime = new Map((s.session?.agents ?? []).map((a) => [a.id, a.runtime]));
  // A renamed agent works the way it did.
  if (renamed && runtime.has(renamed[0])) runtime.set(renamed[1], runtime.get(renamed[0]));
  const asSession = (agents: AgentConfig[]) => agents.map((a) => ({ id: a.id, name: a.name, ...(runtime.get(a.id) ? { runtime: runtime.get(a.id) } : {}), ...(a.avatar ? { avatar: a.avatar } : {}) }));
  store.set({
    settings: next,
    ...(s.session && (patch.agents || patch.theme !== undefined || (patch.prompts && "qaDescription" in patch.prompts))
      ? {
          session: {
            ...s.session,
            ...(patch.agents ? { agents: asSession(next.agents) } : {}),
            // The whole overlay draws in the session's theme.
            ...(patch.theme !== undefined ? { theme: next.theme } : {}),
            // The QA sheet reads its line from the session.
            ...(patch.prompts && "qaDescription" in patch.prompts ? { qaDescription: next.prompts.qaDescription.value } : {}),
          },
        }
      : {}),
  });
  queue = queue.then(() =>
    getApi()
      .saveSettings(patch)
      .then((saved) => {
        // A new picture comes back as its file in avatars/.
        const now = store.get();
        store.set({ settings: saved, ...((patch.agents || patch.theme !== undefined) && now.session ? { session: { ...now.session, agents: asSession(saved.agents), theme: saved.theme } } : {}) });
        // Its threads read the new handle: fetch them again now, not at the next poll.
        if (renamed) handleChanged(...renamed);
        flash(done);
      })
      .catch(async (e: unknown) => {
        flash(e instanceof ApiError || e instanceof Error ? e.message : "Couldn’t save the settings.", "problem");
        // Back to what the repository holds.
        const fresh = await getApi().settings().catch(() => null);
        if (!fresh) return;
        const now = store.get();
        store.set({ settings: fresh, ...(now.session ? { session: { ...now.session, agents: asSession(fresh.agents), theme: fresh.theme } } : {}) });
      }),
  );
}

// ------------------------------------------------------------- the panel

export function SettingsView({ layout, splitPossible }: { layout: Layout; splitPossible: boolean }) {
  const view = useApp((s) => s.view);
  const sub = view.kind === "settings" ? view.sub : undefined;
  const id = view.kind === "settings" ? view.id : undefined;
  useEffect(() => {
    void loadSettings();
  }, []);
  if (sub === "agents") return id ? <AgentPage id={id} /> : <AgentsPage />;
  if (sub === "tasks") return id?.startsWith(BUILT_IN) ? <PromptPage id={id.slice(BUILT_IN.length) as PromptId} /> : id ? <TaskPage id={id} /> : <TasksPage />;
  if (sub === "skills") return id === INSTRUCTIONS ? <InstructionsPage /> : id ? <SkillPage id={id} /> : <SkillsPage />;
  if (sub === "users") return id ? <UserPage handle={id} /> : <UsersPage />;
  if (sub === "profile") return <ProfilePage />;
  if (sub === "mcp") return <McpPage />;
  if (sub === "notifications") return <NotificationsPage />;
  if (sub === "site" && id) return <SiteSettingsPage id={id} />;
  return <SettingsHome layout={layout} splitPossible={splitPossible} />;
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg seg--small" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} className={`seg__btn${value === o.id ? " is-on" : ""}`} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const TEXT_SIZE_OPTIONS = TEXT_SIZES.map((t) => ({ id: String(t), label: `${t}×` }));

/** A row that opens something: icon, words, and a chevron or a key on the right. */
function Row({ icon, title, detail, hint, onClick, tag }: { icon: React.ReactNode; title: string; detail?: string; hint?: React.ReactNode; onClick: () => void; tag?: string }) {
  return (
    <button type="button" className="item" onClick={onClick}>
      <span className="item__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="item__text">
        <span className="item__title">
          {title}
          {tag && <span className="tag mono set__tag">{tag}</span>}
        </span>
        {detail && <span className="item__detail">{detail}</span>}
      </span>
      <span className="item__hint" aria-hidden="true">
        {hint ?? <ChevronRight size={12} />}
      </span>
    </button>
  );
}

function SettingsHome({ layout, splitPossible }: { layout: Layout; splitPossible: boolean }) {
  const session = useApp((s) => s.session);
  const prefs = useApp((s) => s.prefs);
  const settings = useApp((s) => s.settings);
  // A touch screen always draws at its own size: text size is a desktop setting.
  const coarse = useCoarse();
  // A phone's dock has no Search tool: it opens from here.
  const compact = isCompact(useViewport());
  const { over } = usePill(compact);
  const edges = useScrollEdges();
  const agents = settings?.agents ?? session?.agents ?? [];
  const canManage = !!session?.user.can?.manage;
  // An agent changes Outboard's settings only for someone who manages Outboard.
  const asks = canManage ? defaultAgent<{ id: string; default?: boolean }>(agents) : undefined;
  const skills = useSkills();
  useSiteExtensions();
  // The site's own pages: those for everyone, and to someone who manages Outboard, the rest.
  const own = sitePages.filter((p) => p.everyone || canManage);
  return (
    <div className={`set${edges.top ? " is-scrolled" : ""}`} ref={edges.ref} onScroll={edges.onScroll}>
      {/* What a phone's pill has no room for: Search, and a site's tabs past the fourth tool. */}
      {(over.length > 0 || asks) && (
        <div className="set__group">
          {over.map(({ panel, label }) =>
            panel.id === "search" ? (
              <Row key="search" icon={<Search />} title={label} detail="Pages, content and actions" onClick={() => openPalette("search")} />
            ) : (
              <Row key={panel.id} icon={panel.icon()} title={label} onClick={() => togglePanel(panel.id)} />
            ),
          )}
          {/* Settings by asking: the chat opens with the agent named, and what it changes shows here. */}
          {asks && <Row icon={<Bubble />} title="Ask an agent" detail="Updates settings for you" onClick={() => draftMessage(`@${asks.id} `, "settings")} />}
        </div>
      )}
      {/* A phone draws at its own size; its sheet floats or is split, attached to the bottom edge. */}
      <div className="set__group" role="group" aria-labelledby="outboard-set-look">
        <div className="palette__section" id="outboard-set-look">
          Appearance
        </div>
        {/* The theme (themes): the site's, an admin's choice saved to outboard.json. */}
        <ThemePick />
        {/* The theme's own settings, each person's, straight under it (themes): Harbor's are its layout and side. */}
        <ThemeSettings layout={layout} splitPossible={splitPossible} />
        {!coarse && (
          <Pref icon={<TextIcon />} label="Text size">
            <Segmented label="Text size" value={String(prefs.textSize)} options={TEXT_SIZE_OPTIONS} onChange={(v) => pickTextSize(Number(v))} />
          </Pref>
        )}
      </div>
      {/* Who works here: the agents people mention, and the people who sign in. */}
      <div className="set__group" role="group" aria-labelledby="outboard-set-users">
        <div className="palette__section" id="outboard-set-users">
          Users
        </div>
        <Row icon={<Robot />} title="Agents" detail={agents.length ? agents.map((a) => `@${a.id}`).join(", ") : "Who people can @mention"} onClick={() => openSettings({ sub: "agents" })} />
        {canManage && session && <Row icon={<UsersIcon />} title="People" detail={`${session.users.length} ${session.users.length === 1 ? "person" : "people"} can sign in`} onClick={() => openSettings({ sub: "users" })} />}
      </div>
      <div className="set__group" role="group" aria-labelledby="outboard-set-tools">
        <div className="palette__section" id="outboard-set-tools">
          Tools
        </div>
        <Row icon={<TaskIcon />} title="Tasks" detail={tasksSummary(settings?.tasks.length ?? 0)} onClick={() => openSettings({ sub: "tasks" })} />
        <Row icon={<SkillsIcon />} title="Skills" detail={skillsSummary(skills)} onClick={() => openSettings({ sub: "skills" })} />
                <Row icon={<PlugIcon />} title="Connect your AI" detail="Claude, ChatGPT and coding agents" onClick={() => openSettings({ sub: "mcp" })} />
      </div>
      {own.length > 0 && (
        <div className="set__group" role="group" aria-labelledby="outboard-set-site">
          <div className="palette__section" id="outboard-set-site">
            {session?.site.name || "Site"}
          </div>
          {own.map((p) => (
            <Row key={p.id} icon={p.icon ?? <StackIcon />} title={p.label} {...(p.detail ? { detail: p.detail } : {})} onClick={() => openSettings({ sub: "site", id: p.id })} />
          ))}
        </div>
      )}
      {/* Account: your own settings, under an eyebrow like Users and Tools — your profile, and what reaches your Inbox. */}
      {session && (
        <div className="set__group" role="group" aria-labelledby="outboard-set-account">
          <div className="palette__section" id="outboard-set-account">
            Account
          </div>
          <Row icon={<UserIcon />} title="Profile" detail={`${session.user.name} · ${roleLabel(session.user.role)}`} onClick={() => openSettings({ sub: "profile" })} />
          <Row icon={<Tray />} title="Notifications" detail={notificationsSummary(session.user.muted ?? [])} onClick={() => openSettings({ sub: "notifications" })} />
        </div>
      )}
    </div>
  );
}

/** A preference in the panel: its icon and name, the control on the right. */
function Pref({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="set__pref">
      <span className="item__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="settings__label">{label}</span>
      {children}
    </div>
  );
}

const NONE_MUTED: readonly string[] = [];

// ------------------------------------------------------------- notifications

const KINDS = Object.keys(KIND_NAMES) as (keyof typeof KIND_NAMES)[];

function notificationsSummary(muted: readonly string[]): string {
  if (muted.length === 0) return "Everything reaches your Inbox";
  if (muted.length === KINDS.length) return "All turned off";
  const off = KINDS.filter((k) => muted.includes(k)).map((k) => KIND_NAMES[k].toLowerCase());
  return `${off.join(", ")} turned off`.replace(/^./, (c) => c.toUpperCase());
}

/** Which kinds of notification reach your Inbox: a row per kind, On or Off, saved to your entry in users.json. */
function NotificationsPage() {
  const muted = useApp((s) => s.session?.user.muted) ?? NONE_MUTED;
  return (
    <Page title="Notifications" back={() => openSettings()} backLabel="Back to Settings">
      <p className="set__help">Choose what reaches your Inbox, on every device you sign in on. A kind you turn off leaves the Inbox and its count; the comments stay in Chat.</p>
      <div className="set__tunes">
        {KINDS.map((k) => {
          const Icon = KIND_ICON[k];
          return (
            <div key={k} className="set__notif">
              <span className="item__icon" aria-hidden="true">
                <Icon />
              </span>
              <span className="item__text">
                <span className="item__title">{KIND_NAMES[k]}</span>
                <span className="item__detail">{KIND_DETAIL[k]}</span>
              </span>
              <Segmented
                label={KIND_NAMES[k]}
                value={muted.includes(k) ? "off" : "on"}
                options={[
                  { id: "on", label: "On" },
                  { id: "off", label: "Off" },
                ]}
                onChange={(v) => muteKind(k, v === "off")}
              />
            </div>
          );
        })}
      </div>
    </Page>
  );
}

// ------------------------------------------------------------- connect MCP

/** One client's setup: what to do with it, the text to copy (the key shown as …). */
function Snippet({ label, note, text, copy, children }: { label: string; note: string; text: string | null; copy: string; children?: React.ReactNode }) {
  const copyIt = async () => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      flash(`${label} setup copied`);
    } catch {
      flash("Couldn’t copy. Select the text and copy it.", "problem");
    }
  };
  const shown = text ? text.replace(/Bearer [^"\s]+/g, "Bearer …") : "Making your key…";
  return (
    <div className="settings__block">
      <span className="settings__label">{label}</span>
      <p className="settings__note">{note}</p>
      <div className="settings__cmd">
        <code className="set__snippet">{shown}</code>
        <Tip text={copy}>
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" disabled={!text} onClick={() => void copyIt()}>
              <Copy />
            </button>
          )}
        </Tip>
      </div>
      {children}
    </div>
  );
}

// Your own AI works Outboard as you: Claude and ChatGPT connect
// from the address alone and sign in here with OAuth; a coding agent takes a key
// minted when the page opens (never sent with the session), set up the way each
// client takes it.
function McpPage() {
  const session = useApp((s) => s.session);
  const [conn, setConn] = useState<{ url: string; token: string; command: string } | null>(null);
  // An agent that works from a Claude Code session, not Outboard itself: an
  // admin's key for it is minted when the page opens, like yours.
  const sessionAgent = session?.user.can?.manage ? session.agents.find((a) => a.runtime === "session") : undefined;
  const [agentConn, setAgentConn] = useState<{ command: string } | null>(null);
  useEffect(() => {
    getApi()
      .connect()
      .then(setConn)
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!sessionAgent) return;
    getApi()
      .agentKey(sessionAgent.id)
      .then(setAgentConn)
      .catch(() => {});
  }, [sessionAgent?.id]);
  const auth = conn ? `Bearer ${conn.token}` : "";
  const site = session?.site.name ?? "this site";
  const claudeLink = conn ? addToClaude(conn.url, session?.site.name ?? "Site") : null;
  return (
    <Page title="Connect your AI" back={() => openSettings()} backLabel="Back to Settings">
      <p className="set__help">Connect your own Claude or ChatGPT to {site}. It can find and change the site’s words, comment and look after releases as you, so everything it does is signed with your name.</p>
      <div className="set__snippets">
        <Snippet label="Claude or ChatGPT" note={claudeLink ? "Add to Claude opens Claude with this address filled in. In ChatGPT, add a custom connector with it under Settings › Apps & Connectors (your plan may need developer mode). Either asks you to sign in here and allow it." : "Add a custom connector with this address: in Claude under Settings › Connectors, in ChatGPT under Settings › Apps & Connectors (your plan may need developer mode). It asks you to sign in here and allow it."} text={conn?.url ?? null} copy="Copy address">
          {claudeLink && (
            <a className="btn btn--sm set__add" href={claudeLink} target="_blank" rel="noopener noreferrer">
              Add to Claude
              <ArrowUpRight />
            </a>
          )}
        </Snippet>
      </div>
      <div className="palette__section set__eyebrow">Coding agents</div>
      <p className="set__help">For a developer’s agent beside the repository. Each setup holds a key that signs in as you: keep it to yourself.</p>
      <div className="set__snippets">
        <Snippet label="Claude Code" note="Run this in your project’s folder." text={conn?.command ?? null} copy="Copy Claude Code command" />
        <Snippet label="Codex" note="Add this to ~/.codex/config.toml." text={conn ? `[mcp_servers.outboard]\nurl = "${conn.url}"\nhttp_headers = { "Authorization" = "${auth}" }` : null} copy="Copy Codex setup" />
        <Snippet label="Cursor" note="Add this to .cursor/mcp.json in your project." text={conn ? JSON.stringify({ mcpServers: { outboard: { url: conn.url, headers: { Authorization: auth } } } }, null, 2) : null} copy="Copy Cursor setup" />
        <Snippet label="Any MCP client" note="Outboard speaks MCP over streamable HTTP at this address. Sign in with OAuth, or send the key in the Authorization header." text={conn ? `${conn.url}\nAuthorization: ${auth}` : null} copy="Copy address and header" />
        {sessionAgent && <Snippet label={`${sessionAgent.name}’s requests`} note={`Connect a coding agent’s session that works the requests people send ${sessionAgent.name}. It acts as ${sessionAgent.name}, not as you, and its key lasts 90 days.`} text={agentConn?.command ?? null} copy={`Copy ${sessionAgent.name}’s command`} />}
      </div>
    </Page>
  );
}

// ------------------------------------------------------------- a page's frame

function Page({ title, back, backLabel, action, wide, children }: { title: string; back: () => void; backLabel: string; action?: React.ReactNode; wide?: boolean; children: React.ReactNode }) {
  useEscape(true, back);
  const edges = useScrollEdges();
  return (
    <div className={`ed set-page${wide ? " set-page--rows" : ""}`}>
      <div className={`ed__bar${edges.top ? " is-scrolled" : ""}`}>
        <Tip text={backLabel} prefer="bottom">
          {(tip) => (
            <button {...tip} type="button" className="icon-btn" onClick={back}>
              <ChevronLeft />
            </button>
          )}
        </Tip>
        <div className="ed__heading">
          <span className="ed__title">{title}</span>
        </div>
        {action}
      </div>
      <div className="ed__scroll" ref={edges.ref} onScroll={edges.onScroll}>
        {children}
      </div>
    </div>
  );
}

/** One of the site's own Settings pages: its Page, handed what it saved and how to save. */
function SiteSettingsPage({ id }: { id: string }) {
  useSiteExtensions();
  const canManage = useCanManage();
  const settings = useApp((s) => s.settings);
  const page: SitePage | undefined = sitePages.find((p) => p.id === id && (p.everyone || canManage));
  const back = () => openSettings();
  if (!page) {
    return (
      <Page title="Settings" back={back} backLabel="Back to Settings">
        <p className="set__help">{sitePages.some((p) => p.id === id) ? NOT_YOURS : "This page isn’t in the site’s code any more."}</p>
      </Page>
    );
  }
  const value = settings?.siteSettings?.[id];
  const saveValue = (next: unknown) => {
    if (!canManage || !settings) return;
    const kept = { ...settings.siteSettings };
    if (next === null || next === undefined) delete kept[id];
    else kept[id] = next;
    save({ ...settings, siteSettings: kept }, { siteSettings: { [id]: next ?? null } }, `Saved ${page.label}.`);
  };
  const Body = page.Page;
  return (
    <Page title={page.label} back={back} backLabel="Back to Settings" wide>
      <SiteBoundary what={`The ${page.label} settings page`}>
        {settings ? <Body value={value} save={saveValue} canSave={canManage} /> : <Loading label="Loading settings…" />}
      </SiteBoundary>
      {!canManage && <p className="set__help">{NOT_YOURS}</p>}
    </Page>
  );
}

function useCanManage(): boolean {
  return useApp((s) => !!s.session?.user.can?.manage);
}

const NOT_YOURS = "Only someone whose role manages Outboard can change these.";

// ------------------------------------------------------------- agents

function AgentsPage() {
  const settings = useApp((s) => s.settings);
  const canManage = useCanManage();
  return (
    <Page
      title="Agents"
      back={() => openSettings()}
      backLabel="Back to Settings"
      action={
        canManage && (
          <Tip text="Add agent" prefer="bottom">
            {(tip) => (
              <button {...tip} type="button" className="icon-btn" disabled={!settings || settings.agents.length >= 12} onClick={() => openSettings({ sub: "agents", id: "new" })}>
                <Plus />
              </button>
            )}
          </Tip>
        )
      }
    >
      <p className="set__help">Who people can mention with @ in comments and the chat. Each works the requests it’s sent on the release’s draft, following its instructions.</p>
      {!settings ? (
        <Loading label="Loading…" />
      ) : (
        <div className="set__rows">
          {settings.agents.map((a) => (
            <button key={a.id} type="button" className="item" onClick={() => openSettings({ sub: "agents", id: a.id })}>
              <Face handle={a.id} name={a.name} agent picture={a.avatar ?? null} small className="set__rowface" />
              <span className="item__text">
                <span className="item__title">{a.name}</span>
                <span className="item__detail">{`@${a.id}${settings.agents.length > 1 && defaultAgent(settings.agents) === a ? " · Default" : ""}${a.context ? ` · ${a.context}` : ""}`}</span>
              </span>
              <span className="item__hint" aria-hidden="true">
                <ChevronRight size={12} />
              </span>
            </button>
          ))}
        </div>
      )}
      {!canManage && <p className="set__help">{NOT_YOURS}</p>}
    </Page>
  );
}

/** Why a person can't have `handle`, or null. `own` is the handle
 *  they have now; a handle they had before is theirs to take back. */
function handleProblem(handle: string, own: string, people: { handle: string; formerly?: string[] }[], agents: { id: string }[]): string | null {
  if (!/^[a-z0-9-]{1,32}$/.test(handle)) return "A handle is lowercase letters, numbers and hyphens.";
  if (agents.some((a) => a.id === handle)) return `@${handle} is an agent’s handle.`;
  const others = people.filter((u) => u.handle !== own);
  if (others.some((u) => u.handle === handle)) return `@${handle} is taken.`;
  if (others.some((u) => u.formerly?.includes(handle))) return `@${handle} was someone else’s, and their old comments still use it.`;
  return null;
}

/** A person's handle field: `@` before it; lowercase letters, numbers and hyphens only. */
function HandleInput({ value, onChange, onEnter }: { value: string; onChange: (v: string) => void; onEnter?: () => void }) {
  return (
    <span className="set__handle">
      <span aria-hidden="true">@</span>
      <input
        className="input"
        value={value}
        maxLength={32}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onEnter) {
            e.preventDefault();
            onEnter();
          }
        }}
      />
    </span>
  );
}

/** "Copy Editor" → "copy-editor". */
function handleFrom(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

/** An agent's face: a picture of your own, or one of Outboard's
 *  beings, drawn on the agent's colour as a person's initials are. */
function FacePicker({ id, name, value, disabled, onChange }: { id: string; name: string; value: string; disabled: boolean; onChange: (avatar: string) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const picture = !!value && !(AGENT_ICONS as readonly string[]).includes(value);
  const chosen = picture ? null : value || "bot";
  const c = peer(id, true);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      onChange(await squarePicture(f));
    } catch {
      flash("That file isn’t a picture this browser can read.", "problem");
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  return (
    <div className="ed__field">
      <div className="set__picture">
        <Face handle={id} name={name} agent picture={value || null} className="set__face set__face--lg" />
        {!disabled && (
          <div className="set__picture-actions">
            <button type="button" className="btn btn--mini" disabled={busy} onClick={() => file.current?.click()}>
              {picture ? "Change picture…" : "Choose picture…"}
            </button>
            {picture && (
              <button type="button" className="btn btn--mini" onClick={() => onChange("")}>
                Remove
              </button>
            )}
          </div>
        )}
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
      </div>
      <div className="set__faces" role="radiogroup" aria-label="Face" style={{ "--face-bg": c.bg, "--face-ink": c.ink } as React.CSSProperties}>
        {AGENT_ICONS.map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={chosen === n}
            aria-label={FACE_LABELS[n]}
            title={FACE_LABELS[n]}
            className="set__facebtn"
            disabled={disabled}
            onClick={() => onChange(n === "bot" ? "" : n)}
          >
            <AgentGlyph name={n} size={14} />
          </button>
        ))}
      </div>
    </div>
  );
}

const FACE_LABELS: Record<(typeof AGENT_ICONS)[number], string> = {
  bot: "Robot",
  sparkles: "Sparkles",
  brain: "Brain",
  smile: "Smile",
  laugh: "Laugh",
  meh: "Straight face",
  ghost: "Ghost",
  drama: "Masks",
  cat: "Cat",
  dog: "Dog",
  panda: "Panda",
  rabbit: "Rabbit",
  squirrel: "Squirrel",
  rat: "Rat",
  bird: "Bird",
  origami: "Paper crane",
  turtle: "Turtle",
  fish: "Fish",
  shrimp: "Shrimp",
  snail: "Snail",
  bug: "Bug",
  worm: "Worm",
  baby: "Baby",
  "user-round": "Person",
};

function AgentPage({ id }: { id: string }) {
  const settings = useApp((s) => s.settings);
  const people = useApp((s) => s.session?.users);
  const canManage = useCanManage();
  const isNew = id === "new";
  const agent = settings?.agents.find((a) => a.id === id);
  const [name, setName] = useState(agent?.name ?? "");
  const [handle, setHandle] = useState(agent?.id ?? "");
  const [handleTouched, setHandleTouched] = useState(false);
  const [context, setContext] = useState(agent?.context ?? "");
  const mentionables = useMentionables();
  // The skills it keeps to: none named reads them all.
  const [picked, setPicked] = useState<string[]>(agent?.skills ?? []);
  const siteSkills = useSkills();
  // Its face: an icon's name, a picture (a file, or a data URL not yet saved), or "" — the robot.
  const [avatar, setAvatar] = useState(agent?.avatar ?? "");
  // Its two models: "" is the default — the writer's, and its quick model.
  const [model, setModel] = useState(agent?.model ?? "");
  const [quickModel, setQuickModel] = useState(agent?.quickModel ?? "");
  // The site's default agent: the one marked, else the first. Asked about only once there are two.
  const isDefault = !!settings && !isNew && defaultAgent(settings.agents)?.id === id;
  const [makeDefault, setMakeDefault] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // The fields fill once the settings arrive.
  const filled = useRef(!!agent || isNew);
  useEffect(() => {
    if (filled.current || !agent) return;
    filled.current = true;
    setName(agent.name);
    setHandle(agent.id);
    setContext(agent.context);
    setPicked(agent.skills);
    setAvatar(agent.avatar ?? "");
    setModel(agent.model ?? "");
    setQuickModel(agent.quickModel ?? "");
  }, [agent]);
  useEffect(() => {
    if (isNew) nameRef.current?.focus({ preventScroll: true });
  }, [isNew]);
  const back = () => openSettings({ sub: "agents" });
  if (!settings) {
    return (
      <Page title="Agent" back={back} backLabel="Back to Agents">
        <Loading label="Loading…" />
      </Page>
    );
  }
  if (!isNew && !agent) {
    return (
      <Page title="Agent" back={back} backLabel="Back to Agents">
        <p className="set__help">There’s no agent @{id} any more.</p>
      </Page>
    );
  }
  const h = handle.trim().toLowerCase();
  // Renamed: the old handle stays this agent's, and every comment that names it reads the new one.
  const renaming = !isNew && h !== id;
  const others = settings.agents.filter((a) => a.id !== id);
  const problem = !name.trim()
    ? "Give it a name."
    : !/^[a-z0-9-]{1,32}$/.test(h)
      ? "A handle is lowercase letters, numbers and hyphens."
      : others.some((a) => a.id === h)
        ? `There’s an agent @${h} already.`
        : others.some((a) => a.formerly?.includes(h))
          ? `@${h} was another agent’s, and its old comments still use it.`
          : people?.some((p) => p.handle === h)
            ? `@${h} is a person’s handle.`
            : people?.some((p) => p.formerly?.includes(h))
              ? `@${h} was a person’s, and their old comments still use it.`
              : null;
  const changed = isNew || renaming || name.trim() !== agent!.name || context.trim() !== agent!.context || avatar !== (agent!.avatar ?? "") || picked.join() !== agent!.skills.join() || model !== (agent!.model ?? "") || quickModel !== (agent!.quickModel ?? "") || makeDefault;
  const submit = () => {
    if (!canManage || problem || !changed) return;
    // "" tells the server to put the robot back; unset would keep the old face.
    const { model: _model, quickModel: _quick, formerly: _formerly, ...rest } = agent ?? { skills: [] };
    const formerly = renaming ? [...(agent!.formerly ?? []).filter((f) => f !== h), id] : (agent?.formerly ?? []).filter((f) => f !== h);
    // "" goes back to the default; the server reads it as unset.
    const next: AgentConfig = { ...rest, id: h, name: name.trim(), context: context.trim(), skills: picked, avatar, ...(model || agent?.model ? { model } : {}), ...(quickModel || agent?.quickModel ? { quickModel } : {}), ...(formerly.length ? { formerly } : {}) };
    const listed = isNew ? [...settings.agents, next] : settings.agents.map((a) => (a.id === id ? next : a));
    // Made the default: it alone is marked. Otherwise the one that was stays so, marked now there are two.
    const was = defaultAgent(settings.agents);
    const agents = listed.length < 2 ? listed : listed.map((a) => ({ ...a, default: makeDefault ? a === next : a === next ? isDefault : a.id === was?.id }));
    // Sent with `was`, its handle before, so the server keeps everything the form doesn't show.
    const sent = renaming ? agents.map((a) => (a === next ? { ...a, was: id } : a)) : agents;
    // Its tasks follow it; the server moves them in the same commit.
    const tasks = renaming && settings.tasks ? { tasks: settings.tasks.map((t) => (t.agent === id ? { ...t, agent: h } : t)) } : {};
    save({ ...settings, agents, ...tasks }, { agents: sent }, isNew ? `@${h} added` : renaming ? `@${id} is now @${h}` : "Agent saved", renaming ? [id, h] : undefined);
    back();
  };
  const remove = () =>
    store.set({
      modal: {
        kind: "confirm",
        title: `Remove @${id}?`,
        message: `${agent!.name} leaves the mention list. Threads that asked it keep their history; nothing new reaches it.`,
        confirm: "Remove",
        destructive: true,
        run: () => {
          const agents = settings.agents.filter((a) => a.id !== id);
          save({ ...settings, agents }, { agents }, `@${id} removed`);
          back();
        },
      },
    });
  return (
    <Page
      title={isNew ? "New agent" : agent!.name}
      back={back}
      backLabel="Back to Agents"
      action={
        canManage && (
          <button type="button" className="btn btn--mini btn--primary" disabled={!!problem || !changed} onClick={submit}>
            {isNew ? "Add" : "Save"}
          </button>
        )
      }
    >
      <form
        className="ed__fields"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <FacePicker id={h || "new"} name={name.trim() || "Agent"} value={avatar} disabled={!canManage} onChange={setAvatar} />
        <label className="ed__field">
          <span className="ed__label">Name</span>
          <input
            ref={nameRef}
            className="input"
            value={name}
            maxLength={40}
            disabled={!canManage}
            placeholder="Copy Editor"
            autoComplete="off"
            onChange={(e) => {
              setName(e.target.value);
              if (isNew && !handleTouched) setHandle(handleFrom(e.target.value));
            }}
          />
        </label>
        <label className="ed__field">
          <span className="ed__label">Handle</span>
          {canManage ? (
            <HandleInput
              value={handle}
              onChange={(v) => {
                setHandleTouched(true);
                setHandle(v);
              }}
            />
          ) : (
            <span className="ed__fixed">@{id}</span>
          )}
          {renaming && !problem && <span className="ed__help">Its comments and mentions show @{h || "…"}, and its keys keep working. @{id} stays its own.</span>}
        </label>
        <div className="ed__field">
          <span className="ed__label">Role</span>
          {/* @ picks a person or an agent, as in a comment: "when you change copy, mention @voice". */}
          <BlockEditor field value={context} onChange={setContext} people={mentionables} placeholder="What this agent is for: its part of the work, what to leave to others, and who to mention when." label="Role" disabled={!canManage} />
          {/* The site's rules live in its instructions file, which every agent reads. */}
          <span className="ed__help">
            This agent’s own part. Rules for every agent go in{" "}
            <button type="button" className="set__link" onClick={() => openSettings({ sub: "skills", id: INSTRUCTIONS })}>
              Site instructions
            </button>
            . Type @ to name a person or an agent, such as one to hand work to.
          </span>
        </div>
        {(isNew ? settings.agents.length > 0 : settings.agents.length > 1) && (
          <div className="ed__field">
            <div className="set__switchrow">
              <span className="ed__label" id="outboard-agent-default">
                Default agent
              </span>
              <Switch on={isDefault || makeDefault} labelledBy="outboard-agent-default" disabled={!canManage || isDefault} onChange={setMakeDefault} />
            </div>
            <span className="ed__help">{isDefault ? "Suggest, QA, tags and requests that name no agent go to this one. To change it, make another agent the default." : "The default agent takes Suggest, QA, tags and requests that name no agent."}</span>
          </div>
        )}
        {settings.models && <AgentModels models={settings.models} model={model} quickModel={quickModel} disabled={!canManage} onModel={setModel} onQuickModel={setQuickModel} />}
        {siteSkills && siteSkills.skills.length > 0 && <AgentSkills skills={siteSkills.skills} picked={picked} disabled={!canManage} handle={h} onChange={setPicked} />}
        {problem && name.trim() && <p className="form__error">{problem}</p>}
        {!canManage && <p className="set__help">{NOT_YOURS}</p>}
        {canManage && !isNew && settings.agents.length > 1 && (
          <div className="set__danger">
            <button type="button" className="btn btn--sm" onClick={remove}>
              Remove agent
            </button>
          </div>
        )}
      </form>
    </Page>
  );
}

/** A model's name without its provider's: "Sonnet 5.5" for "Claude Sonnet 5.5". */
const modelLabel = (provider: string, name: string) => (name.startsWith(`${provider} `) ? name.slice(provider.length + 1) : name);

/** An agent's two models: the thinking model it works on,
 *  and the quick model that makes clear, simple changes first. */
function AgentModels({ models, model, quickModel, disabled, onModel, onQuickModel }: { models: NonNullable<EditableSettings["models"]>; model: string; quickModel: string; disabled: boolean; onModel: (v: string) => void; onQuickModel: (v: string) => void }) {
  const { thinking, quick } = models;
  // The default is the writer's own model: picking it stores nothing.
  const thinkingOptions = [...thinking.models.map((m) => ({ id: m.id, label: modelLabel(thinking.name, m.name) })), ...(model && !thinking.models.some((m) => m.id === model) ? [{ id: model, label: model }] : [])];
  const quickOptions = [...quick.models.map((m) => ({ id: m.id, label: modelLabel(quick.name, m.name) })), ...(quickModel && quickModel !== "off" && !quick.models.some((m) => m.id === quickModel) ? [{ id: quickModel, label: quickModel }] : []), { id: "off", label: "Off" }];
  const pick = (set: (v: string) => void) => (disabled ? () => undefined : set);
  return (
    <>
      <div className="ed__field">
        <span className="ed__label">Thinking model</span>
        <div className="set__repeat">
          <Segmented label="Thinking model" value={model || thinking.model} options={thinkingOptions} onChange={pick((v) => onModel(v === thinking.model ? "" : v))} />
        </div>
        <span className="ed__help">{thinking.ready ? "Reads the request, works out the change and checks it on the page." : (thinking.needs ?? `Needs ${thinking.keyVar} on the server, or a coding agent connected to work requests.`)}</span>
      </div>
      <div className="ed__field">
        <span className="ed__label">Quick model</span>
        <div className="set__repeat">
          <Segmented label="Quick model" value={quickModel || quick.model} options={quickOptions} onChange={pick((v) => onQuickModel(v === quick.model ? "" : v))} />
        </div>
        <span className="ed__help">
          {quickModel === "off"
            ? "Off. The thinking model takes every request."
            : quick.ready
              ? "Makes a clear, simple change to the content a comment is on, like new words, taking something out or moving it, in a few seconds. Anything else goes to the thinking model."
              : (quick.needs ?? `Needs ${quick.keyVar} on the server.`)}
        </span>
      </div>
    </>
  );
}

// ------------------------------------------------------------- skills

/** The ids the Skills pages take beside a skill's: no skill's name can be either. */
const INSTRUCTIONS = "+instructions";
const NEW_SKILL = "+new";
const NOT_ADMIN = "Only an admin can change skills.";

let skillsLoading: string | null = null;

/** The site's instructions and skills as the active draft holds them, read once per draft. */
function useSkills(): SkillsView | null {
  const scope = useApp((s) => s.scope);
  const held = useApp((s) => s.skills);
  useEffect(() => {
    if (held?.scope === scope || skillsLoading === scope) return;
    skillsLoading = scope;
    getApi()
      .skills()
      .then((view) => {
        if (store.get().scope === scope) store.set({ skills: { scope, view } });
      })
      .catch(() => undefined)
      .finally(() => {
        if (skillsLoading === scope) skillsLoading = null;
      });
  }, [scope, held?.scope]);
  return held?.scope === scope ? held.view : null;
}

function skillsSummary(view: SkillsView | null): string {
  if (!view) return "What agents read before they work";
  const n = view.skills.length;
  const skills = n === 0 ? "no skills yet" : `${n} ${n === 1 ? "skill" : "skills"}`;
  return view.instructions.exists ? `Site instructions and ${skills}` : n === 0 ? "How agents write and build here" : `${skills.charAt(0).toUpperCase()}${skills.slice(1)}`;
}

/** Saves go one after another, as the commits will. */
let skillsQueue: Promise<unknown> = Promise.resolve();

/** Shown at once; committed to the draft behind it, and put back as the draft holds it if that fails. */
function saveSkills(next: SkillsView, request: () => Promise<SkillsView>, done: string): void {
  const scope = store.get().scope;
  store.set({ skills: { scope, view: next } });
  skillsQueue = skillsQueue.then(() =>
    request()
      .then((view) => {
        if (store.get().scope === scope) store.set({ skills: { scope, view } });
        flash(done);
      })
      .catch(async (e: unknown) => {
        flash(e instanceof ApiError || e instanceof Error ? e.message : "Couldn’t save the skill.", "problem");
        const fresh = await getApi()
          .skills()
          .catch(() => null);
        if (fresh && store.get().scope === scope) store.set({ skills: { scope, view: fresh } });
      }),
  );
}

/** "Brand voice" → "brand-voice", as the server names a skill's folder. */
function skillIdFrom(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

function SkillsPage() {
  const view = useSkills();
  const canManage = useCanManage();
  return (
    <Page
      title="Skills"
      back={() => openSettings()}
      backLabel="Back to Settings"
      action={
        canManage && (
          <Tip text="New skill" prefer="bottom">
            {(tip) => (
              <button {...tip} type="button" className="icon-btn" disabled={!view} onClick={() => openSettings({ sub: "skills", id: NEW_SKILL })}>
                <Plus />
              </button>
            )}
          </Tip>
        )
      }
    >
      <p className="set__help">What agents read before they work. They’re files in the site’s repository, so Outboard’s agent, Claude Code, Codex and Cursor all follow the same ones. A change is made on this draft and published with it.</p>
      {!view ? (
        <Loading label="Loading…" />
      ) : (
        <>
          <div className="set__rows" role="group" aria-labelledby="outboard-skills-always">
            <div className="palette__section" id="outboard-skills-always">
              Every request
            </div>
            <Row icon={<PromptIcon />} title="Site instructions" detail={view.instructions.exists ? `${view.instructions.path} · what every agent reads first` : "None yet · the rules every agent reads first"} onClick={() => openSettings({ sub: "skills", id: INSTRUCTIONS })} />
          </div>
          <div className="set__rows" role="group" aria-labelledby="outboard-skills-needed">
            <div className="palette__section" id="outboard-skills-needed">
              When it’s needed
            </div>
            {view.skills.map((k) => (
              <Row key={k.id} icon={<PageIcon />} title={k.title} detail={k.description || k.path} onClick={() => openSettings({ sub: "skills", id: k.id })} />
            ))}
            {view.skills.length === 0 && <p className="set__help set__empty">{canManage ? "None yet. Add one for how the site writes, or how its pages are laid out; an agent reads it when a request needs it." : "None yet."}</p>}
          </div>
        </>
      )}
      {!canManage && <p className="set__help">{NOT_ADMIN}</p>}
    </Page>
  );
}

function InstructionsPage() {
  const view = useSkills();
  const canManage = useCanManage();
  const [text, setText] = useState(view?.instructions.text ?? "");
  const filled = useRef(!!view);
  useEffect(() => {
    if (filled.current || !view) return;
    filled.current = true;
    setText(view.instructions.text);
  }, [view]);
  const back = () => openSettings({ sub: "skills" });
  const changed = !!view && text.trimEnd() !== view.instructions.text;
  const submit = () => {
    if (!view || !canManage || !changed) return;
    const clean = text.trimEnd();
    saveSkills({ ...view, instructions: { ...view.instructions, text: clean, exists: view.instructions.exists || !!clean } }, () => getApi().saveInstructions(clean), "Site instructions saved");
    back();
  };
  return (
    <Page
      title="Site instructions"
      back={back}
      backLabel="Back to Skills"
      action={
        canManage && (
          <button type="button" className="btn btn--mini btn--primary" disabled={!changed} onClick={submit}>
            Save
          </button>
        )
      }
    >
      {!view ? (
        <Loading label="Loading…" />
      ) : (
        <div className="ed__fields">
          <div className="ed__field">
            <span className="ed__label">Instructions</span>
            <BlockEditor field className="set__tall" value={text} onChange={setText} label="Instructions" disabled={!canManage} placeholder="What every agent should know about this site: who it’s for, how it sounds, where its words and pages live, what to leave alone." />
            <span className="ed__help">Saved to {view.instructions.path} on this draft, and published with it. Every agent reads it before every request.</span>
          </div>
          {!canManage && <p className="set__help">{NOT_ADMIN}</p>}
        </div>
      )}
    </Page>
  );
}

function SkillPage({ id }: { id: string }) {
  const view = useSkills();
  const canManage = useCanManage();
  const isNew = id === NEW_SKILL;
  const skill = view?.skills.find((k) => k.id === id);
  const [name, setName] = useState("");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [body, setBody] = useState(skill?.body ?? "");
  const nameRef = useRef<HTMLInputElement>(null);
  const filled = useRef(!!skill || isNew);
  useEffect(() => {
    if (filled.current || !skill) return;
    filled.current = true;
    setDescription(skill.description);
    setBody(skill.body);
  }, [skill]);
  useEffect(() => {
    if (isNew) nameRef.current?.focus({ preventScroll: true });
  }, [isNew]);
  const back = () => openSettings({ sub: "skills" });
  if (!view) {
    return (
      <Page title="Skill" back={back} backLabel="Back to Skills">
        <Loading label="Loading…" />
      </Page>
    );
  }
  if (!isNew && !skill) {
    return (
      <Page title="Skill" back={back} backLabel="Back to Skills">
        <p className="set__help">There’s no such skill on this draft.</p>
      </Page>
    );
  }
  const newId = skillIdFrom(name);
  const when = description.replace(/\s+/g, " ").trim();
  const problem = isNew && !newId ? "Give it a name." : isNew && view.skills.some((k) => k.id === newId) ? `There’s a skill called “${name.trim()}” already.` : !when ? "Say when to use it." : !body.trim() ? "Write its instructions." : null;
  const changed = isNew || when !== skill!.description || body.trimEnd() !== skill!.body;
  const submit = () => {
    if (!canManage || problem || !changed) return;
    const title = isNew ? `${newId.charAt(0).toUpperCase()}${newId.slice(1).replace(/-/g, " ")}` : skill!.title;
    const shown = { id: isNew ? newId : id, title, path: isNew ? `.claude/skills/${newId}/SKILL.md` : skill!.path, description: when, body: body.trimEnd() };
    const skills = isNew ? [...view.skills, shown].sort((a, b) => a.id.localeCompare(b.id)) : view.skills.map((k) => (k.id === id ? shown : k));
    saveSkills({ ...view, skills }, () => getApi().saveSkill(isNew ? null : id, { ...(isNew ? { name } : {}), description: when, body }), isNew ? `${title} added` : `${title} saved`);
    back();
  };
  const remove = () =>
    store.set({
      modal: {
        kind: "confirm",
        title: `Delete ${skill!.title}?`,
        message: "Its folder leaves the repository on this draft, and agents stop reading it once the draft is published.",
        confirm: "Delete",
        destructive: true,
        run: () => {
          saveSkills({ ...view, skills: view.skills.filter((k) => k.id !== id) }, () => getApi().deleteSkill(id), `${skill!.title} deleted`);
          back();
        },
      },
    });
  return (
    <Page
      title={isNew ? "New skill" : skill!.title}
      back={back}
      backLabel="Back to Skills"
      action={
        canManage && (
          <button type="button" className="btn btn--mini btn--primary" disabled={!!problem || !changed} onClick={submit}>
            {isNew ? "Add" : "Save"}
          </button>
        )
      }
    >
      <form
        className="ed__fields"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="ed__field">
          <span className="ed__label">Name</span>
          {isNew ? (
            <input ref={nameRef} className="input" value={name} maxLength={64} placeholder="Brand voice" autoComplete="off" onChange={(e) => setName(e.target.value)} />
          ) : (
            <>
              <span className="ed__fixed">{skill!.title}</span>
              <span className="ed__help">Agents know it by this name, so it stays.</span>
            </>
          )}
        </label>
        <label className="ed__field">
          <span className="ed__label">When to use</span>
          <textarea className="input set__area set__area--short" value={description} maxLength={1024} rows={2} disabled={!canManage} placeholder="Writing or changing words on the site: headlines, buttons, posts." onChange={(e) => setDescription(e.target.value)} />
          <span className="ed__help">Agents read only this until a request needs the skill, then the whole of it.</span>
        </label>
        <div className="ed__field">
          <span className="ed__label">Instructions</span>
          <BlockEditor field className="set__tall" value={body} onChange={setBody} label="Instructions" disabled={!canManage} placeholder="Plain, warm and exact. Type / for headings and lists." />
          <span className="ed__help">Saved to {isNew ? `.claude/skills/${newId || "…"}/SKILL.md` : skill!.path} on this draft, and published with it.</span>
        </div>
        {problem && (isNew ? name.trim() : true) && changed && <p className="form__error">{problem}</p>}
        {!canManage && <p className="set__help">{NOT_ADMIN}</p>}
        {canManage && !isNew && (
          <div className="set__danger">
            <button type="button" className="btn btn--sm" onClick={remove}>
              Delete skill
            </button>
          </div>
        )}
      </form>
    </Page>
  );
}

/** Which skills an agent keeps to: every one is on until one is turned off; the last stays on. */
function AgentSkills({ skills, picked, disabled, handle, onChange }: { skills: SkillsView["skills"]; picked: string[]; disabled: boolean; handle: string; onChange: (next: string[]) => void }) {
  const known = picked.filter((p) => skills.some((k) => k.id === p));
  const on = (k: string) => known.length === 0 || known.includes(k);
  const toggle = (k: string) => {
    const now = skills.filter((s) => on(s.id)).map((s) => s.id);
    const next = now.includes(k) ? now.filter((x) => x !== k) : [...now, k];
    if (next.length === 0) return;
    onChange(next.length === skills.length ? [] : skills.filter((s) => next.includes(s.id)).map((s) => s.id));
  };
  const count = skills.filter((s) => on(s.id)).length;
  return (
    <div className="ed__field">
      <span className="ed__label" id="outboard-agent-skills">
        Skills
      </span>
      <div className="set__presets set__skills" role="group" aria-labelledby="outboard-agent-skills">
        {skills.map((k) => {
          const isOn = on(k.id);
          return (
            <button key={k.id} type="button" className="btn btn--mini" aria-pressed={isOn} disabled={disabled || (isOn && count === 1)} onClick={() => toggle(k.id)}>
              {isOn && <Check size={12} />}
              {k.title}
            </button>
          );
        })}
      </div>
      <span className="ed__help">{`Reads one when a request calls for it. Turn one off to keep it from @${handle || "this agent"}.`}</span>
    </div>
  );
}

// ------------------------------------------------------------- tasks

function tasksSummary(n: number): string {
  return n === 0 ? "QA, auto-tagging and your own" : `${n} of your own, with QA and auto-tagging`;
}

/** The runs of a task in this draft's chat and General updates' (where a
 *  schedule's go), newest first. */
function runsOf(threads: readonly Thread[], id: string): Thread[] {
  const seen = new Set<string>();
  return threads.filter((t) => !!runAt(t, id) && !seen.has(t.id) && !!seen.add(t.id)).sort((a, b) => runAt(b, id).localeCompare(runAt(a, id)));
}

/** When a task last ran in a thread: the thread it opened, or its newest reply in one. Empty: never. */
function runAt(t: Thread, id: string): string {
  if (t.task?.id === id) return t.comments[0]?.at ?? "";
  for (let i = t.comments.length - 1; i >= 0; i--) if (t.comments[i]!.task?.id === id) return t.comments[i]!.at;
  return "";
}

// ------------------------------------------------------------- schedules

type Runs = "hand" | "once" | "repeat" | "event";
type Unit = "day" | "week" | "month";
const RUNS: { id: Runs; label: string }[] = [
  { id: "hand", label: "By hand" },
  { id: "once", label: "Once" },
  { id: "repeat", label: "Repeats" },
  // After something happens in Outboard.
  { id: "event", label: "When…" },
];
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** Monday first, as a week reads. */
const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;
/** The sets of days people choose most, a press each. */
const PRESETS: { label: string; days: readonly number[] }[] = [
  { label: "Weekdays", days: [1, 2, 3, 4, 5] },
  { label: "Weekends", days: [6, 0] },
  { label: "Every day", days: [1, 2, 3, 4, 5, 6, 0] },
];
const sameDays = (a: readonly number[], b: readonly number[]) => a.length === b.length && b.every((d) => a.includes(d));

/** This browser's time zone: where a new schedule's 9:00 is. */
function browserZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Tomorrow's date here, as a date input holds it. */
function tomorrow(): string {
  const d = new Date(Date.now() + 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A schedule as the fields hold it: every field kept while another choice is shown. */
interface When {
  runs: Runs;
  unit: Unit;
  /** As typed: a number from 1 once it's checked. */
  interval: string;
  days: number[];
  date: number;
  at: string;
  on: string;
  /** The day a repeat begins. */
  start: string;
  tz: string;
  /** What it follows, when it runs after something happens. */
  event: TaskEvent;
  /** "agent-done" only: whose finished request; empty for any agent's. */
  after: string;
}

function whenOf(s: Schedule | undefined, t?: Trigger): When {
  const tz = s?.tz ?? browserZone();
  const base: When = { runs: "hand", unit: "week", interval: "1", days: [1], date: 1, at: "09:00", on: tomorrow(), start: dayIn(Date.now(), tz), tz, event: t?.event ?? "agent-done", after: t?.agent ?? "" };
  if (t) return { ...base, runs: "event" };
  if (!s) return base;
  if ("once" in s) return { ...base, runs: "once", on: s.once.slice(0, 10), at: s.once.slice(11) };
  return { ...base, runs: "repeat", unit: s.every, interval: String(s.interval ?? 1), at: s.at, ...(s.start ? { start: s.start } : {}), ...(s.every === "week" ? { days: [...s.days] } : {}), ...(s.every === "month" ? { date: s.date } : {}) };
}

/** The schedule the fields say, null for by hand, or what's wrong with it. */
function scheduleOf(w: When): { ok: true; schedule: Schedule | null } | { ok: false; error: string } {
  if (w.runs === "hand" || w.runs === "event") return { ok: true, schedule: null };
  if (w.runs === "once") return parseSchedule({ once: `${w.on}T${w.at}`, tz: w.tz });
  if (w.unit === "week" && w.days.length === 0) return { ok: false, error: "Choose a day of the week." };
  const n = Number(w.interval);
  if (!Number.isInteger(n) || n < 1 || n > MAX_INTERVAL) return { ok: false, error: `Repeat every 1 to ${MAX_INTERVAL} ${w.unit}s.` };
  return parseSchedule({ every: w.unit, ...(n > 1 ? { interval: n } : {}), ...(w.unit === "week" ? { days: w.days } : {}), ...(w.unit === "month" ? { date: w.date } : {}), start: w.start, at: w.at, tz: w.tz });
}

/** The trigger the fields say, or null when it doesn't run after an event. */
function triggerOf(w: When): Trigger | null {
  if (w.runs !== "event") return null;
  return { event: w.event, ...(w.event === "agent-done" ? { agent: w.after } : {}) };
}

/** "Mon 9 Nov, 9:00", in the schedule's own zone. */
function slotLabel(t: number, tz: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(t);
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  return `${get("weekday")} ${get("day")} ${get("month")}, ${Number(get("hour"))}:${get("minute")}`;
}

function WhenFields({ when, onChange, disabled, schedule, agents }: { when: When; onChange: (w: When) => void; disabled: boolean; schedule: Schedule | null; agents: readonly { id: string; name?: string }[] }) {
  const set = (patch: Partial<When>) => !disabled && onChange({ ...when, ...patch });
  // A preview of when it runs: the next few, so "every 2 weeks" can be checked at a glance.
  const upcoming = schedule ? upcomingSlots(schedule, Date.now(), 5) : [];
  const zone = when.tz === browserZone() ? "" : ` (${when.tz.replace(/_/g, " ")})`;
  const one = when.interval === "1";
  const units: { id: Unit; label: string }[] = [
    { id: "day", label: one ? "Day" : "Days" },
    { id: "week", label: one ? "Week" : "Weeks" },
    { id: "month", label: one ? "Month" : "Months" },
  ];
  const toggle = (d: number) => set({ days: when.days.includes(d) ? when.days.filter((x) => x !== d) : [...when.days, d] });
  return (
    <>
      <div className="ed__field">
        <span className="ed__label">Runs</span>
        <div className="set__repeat">
          <Segmented label="Runs" value={when.runs} options={RUNS} onChange={(runs) => set({ runs })} />
        </div>
      </div>
      {when.runs === "event" && (
        <div className="ed__field">
          <span className="ed__label" id="outboard-task-event">
            When
          </span>
          {/* A dropdown, as the device picker is; where its run goes, below. */}
          <SelectField labelId="outboard-task-event" label="When" value={when.event} disabled={disabled} options={TRIGGERS.map((t) => ({ id: t.event, label: t.label }))} onChange={(event) => set({ event })} />
          <span className="ed__help">{TRIGGERS.find((t) => t.event === when.event)!.where}.</span>
        </div>
      )}
      {when.runs === "event" && when.event === "agent-done" && (
        <div className="ed__field">
          <span className="ed__label" id="outboard-task-after">
            Which agent
          </span>
          {/* Always one named agent: no "any". */}
          <SelectField labelId="outboard-task-after" label="Which agent" value={when.after} disabled={disabled} placeholder="Choose an agent" options={agents.map((a) => ({ id: a.id, label: `@${a.id}` }))} onChange={(after) => set({ after })} />
        </div>
      )}
      {when.runs === "repeat" && (
        <div className="ed__field">
          <span className="ed__label" id="outboard-task-every">
            Every
          </span>
          <div className="set__every">
            <input type="number" className="input" inputMode="numeric" min={1} max={MAX_INTERVAL} aria-labelledby="outboard-task-every" value={when.interval} disabled={disabled} onChange={(e) => set({ interval: e.target.value })} />
            <div className="set__repeat">
              <Segmented label="Repeats every" value={when.unit} options={units} onChange={(unit) => set({ unit })} />
            </div>
          </div>
        </div>
      )}
      {when.runs === "repeat" && when.unit === "week" && (
        <div className="ed__field">
          <span className="ed__label" id="outboard-task-days">
            On these days
          </span>
          {/* Any days of the week: a chip each, ticked when on, apart from one
              another so they don't read as one choice of seven; and the common
              sets in one press. */}
          <div className="set__days" role="group" aria-labelledby="outboard-task-days">
            {WEEK.map((d) => {
              const on = when.days.includes(d);
              return (
                <button key={d} type="button" aria-pressed={on} aria-label={DAY_FULL[d]} className={`chip set__day${on ? " is-on" : ""}`} disabled={disabled} onClick={() => toggle(d)}>
                  {on && <Check />}
                  {DAY_NAMES[d]}
                </button>
              );
            })}
          </div>
          <div className="set__presets">
            {PRESETS.map((p) => (
              <button key={p.label} type="button" className="btn btn--mini" aria-pressed={sameDays(when.days, p.days)} disabled={disabled} onClick={() => set({ days: [...p.days] })}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
      )}
      {(when.runs === "once" || when.runs === "repeat") && (
        <div className="set__when">
          {when.runs === "once" && (
            <label className="ed__field">
              <span className="ed__label">Date</span>
              <input type="date" className="input" value={when.on} disabled={disabled} onChange={(e) => set({ on: e.target.value })} />
            </label>
          )}
          {when.runs === "repeat" && (
            <label className="ed__field">
              <span className="ed__label">Starts</span>
              <input type="date" className="input" value={when.start} min={dayIn(Date.now(), when.tz)} disabled={disabled} onChange={(e) => set({ start: e.target.value })} />
            </label>
          )}
          {when.runs === "repeat" && when.unit === "month" && (
            <label className="ed__field">
              <span className="ed__label">Day of the month</span>
              <input type="number" className="input" inputMode="numeric" min={1} max={28} value={when.date} disabled={disabled} onChange={(e) => set({ date: Math.round(Number(e.target.value)) })} />
            </label>
          )}
          <label className="ed__field">
            <span className="ed__label">Time{zone}</span>
            <input type="time" className="input" value={when.at} disabled={disabled} onChange={(e) => set({ at: e.target.value })} />
          </label>
        </div>
      )}
      {schedule && !("once" in schedule) && upcoming.length > 0 && (
        <div className="ed__field">
          <span className="ed__label" id="outboard-task-upcoming">
            {describeSchedule(schedule)}
          </span>
          <ol className="set__upcoming" aria-labelledby="outboard-task-upcoming">
            {upcoming.map((t) => (
              <li key={t}>{slotLabel(t, schedule.tz)}</li>
            ))}
          </ol>
        </div>
      )}
      {schedule && <span className="ed__help">Its words go to General updates as your message, so your role decides what the agent may change there.</span>}
      {when.runs === "event" && (
        <span className="ed__help">
          {TRIGGERS.find((t) => t.event === when.event)!.inThread
            ? "Its words go out as your message, once for each, so your role decides what the agent may change. Tasks that follow the same thing take turns, in the order they’re listed, and never answer one another."
            : "Its words go out as your message, once for each draft, so your role decides what the agent may change."}
        </span>
      )}
    </>
  );
}

/** How a run stands, in a line: its agent's state, else its last word. */
function runDetail(t: Thread): string {
  if (t.agent?.state === "queued") return "Waiting for its agent";
  if (t.agent?.state === "working") return "Working…";
  const last = t.comments[t.comments.length - 1];
  if (t.comments.length > 1 && last) return last.body.replace(/\s+/g, " ").slice(0, 120);
  return t.resolved ? "Resolved" : "No reply yet";
}

/** Tasks: work an agent does from saved words. The site's own run
 *  when someone presses Run now; Outboard's built-in ones (QA's proofreading,
 *  the auto-tagger — the old Prompts page) run when something happens, and
 *  only their words change here. */
function TasksPage() {
  const settings = useApp((s) => s.settings);
  const canManage = useCanManage();
  const back = () => openSettings();
  return (
    <Page
      title="Tasks"
      back={back}
      backLabel="Back to Settings"
      action={
        canManage && (
          <Tip text="New task" prefer="bottom">
            {(tip) => (
              <button {...tip} type="button" className="icon-btn" disabled={!settings || settings.tasks.length >= 24} onClick={() => openSettings({ sub: "tasks", id: "new" })}>
                <Plus />
              </button>
            )}
          </Tip>
        )
      }
    >
      <p className="set__help">Work an agent does from saved words. Run one and its words go to this draft’s chat as your message, so the agent works it like any request. A task on a schedule runs on its own, in General updates; one set to run when something happens answers it where it happened.</p>
      {!settings ? (
        <Loading label="Loading…" />
      ) : (
        <>
          <div className="set__rows" role="group" aria-labelledby="outboard-tasks-own">
            <div className="palette__section" id="outboard-tasks-own">
              Your tasks
            </div>
            {settings.tasks.map((t) => (
              <Row key={t.id} icon={<TaskIcon />} title={t.name} detail={`${t.paused && (t.schedule || t.on) ? "Off · " : ""}${t.schedule ? describeSchedule(t.schedule) : t.on ? describeTrigger(t.on) : "By hand"} · @${t.agent} · ${t.prompt.replace(/\s+/g, " ")}`} onClick={() => openSettings({ sub: "tasks", id: t.id })} />
            ))}
            {settings.tasks.length === 0 && <p className="set__help set__empty">{canManage ? "None yet. Save what you ask an agent often, such as a weekly check of every page, and run it from here." : "None yet."}</p>}
          </div>
          <div className="set__rows" role="group" aria-labelledby="outboard-tasks-built-in">
            <div className="palette__section" id="outboard-tasks-built-in">
              Built in
            </div>
            {PROMPTS.map((p) => (
              <Row key={p.id} icon={<EventIcon />} title={p.title} detail={p.when} {...(settings.prompts[p.id].custom || (p.description && settings.prompts[p.description].custom) ? { tag: "Changed" } : {})} onClick={() => openSettings({ sub: "tasks", id: `${BUILT_IN}${p.id}` })} />
            ))}
          </div>
        </>
      )}
      {!canManage && <p className="set__help">{NOT_YOURS}</p>}
    </Page>
  );
}

/** Everyone a role or a prompt may name: every agent and every person, by handle. */
function useMentionables(): Mentionable[] {
  const agents = useApp((s) => s.settings?.agents);
  const users = useApp((s) => s.session?.users);
  return useMemo(() => [...(agents ?? []).map((a) => ({ handle: a.id, name: a.name, agent: true })), ...(users ?? []).map((u) => ({ handle: u.handle, name: u.name }))], [agents, users]);
}

/** "Weekly content audit" → "weekly-content-audit". */
function taskId(name: string, taken: readonly TaskConfig[]): string {
  const base = handleFrom(name).slice(0, 36) || "task";
  let id = base;
  for (let i = 2; taken.some((t) => t.id === id); i++) id = `${base}-${i}`;
  return id;
}

function TaskPage({ id }: { id: string }) {
  const settings = useApp((s) => s.settings);
  const threads = useApp((s) => s.threads);
  const mayAsk = useApp((s) => (s.session?.user.can?.agent ?? "none") !== "none");
  const canManage = useCanManage();
  const isNew = id === "new";
  const task = settings?.tasks.find((t) => t.id === id);
  const agents = settings?.agents ?? [];
  const [name, setName] = useState(task?.name ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [agent, setAgent] = useState(task?.agent ?? agents[0]?.id ?? "");
  const [when, setWhen] = useState<When>(() => whenOf(task?.schedule, task?.on));
  // Turned off: keeps when it runs, runs nothing on its own.
  const [paused, setPaused] = useState(!!task?.paused);
  const me = useApp((s) => s.session?.user.handle);
  const mainThreads = useApp((s) => s.mainThreads);
  const mentionables = useMentionables();
  const nameRef = useRef<HTMLInputElement>(null);
  const filled = useRef(!!task || (isNew && !!settings));
  useEffect(() => {
    if (filled.current || !settings) return;
    filled.current = true;
    if (task) {
      setName(task.name);
      setPrompt(task.prompt);
      setAgent(task.agent);
      setWhen(whenOf(task.schedule, task.on));
      setPaused(!!task.paused);
    } else setAgent(settings.agents[0]?.id ?? "");
  }, [settings, task]);
  useEffect(() => {
    if (isNew) nameRef.current?.focus({ preventScroll: true });
  }, [isNew]);
  const back = () => openSettings({ sub: "tasks" });
  if (!settings) {
    return (
      <Page title="Task" back={back} backLabel="Back to Tasks">
        <Loading label="Loading…" />
      </Page>
    );
  }
  if (!isNew && !task) {
    return (
      <Page title="Task" back={back} backLabel="Back to Tasks">
        <p className="set__help">That task isn’t here any more.</p>
      </Page>
    );
  }
  const n = name.trim();
  const p = prompt.trim();
  const agentGone = !agents.some((a) => a.id === agent);
  const sched = scheduleOf(when);
  const schedule = sched.ok ? sched.schedule : null;
  const passed = !!schedule && "once" in schedule && nextSlot(schedule, Date.now()) === null;
  const trigger = triggerOf(when);
  // Either one changed is both sent: a task runs on a schedule or after an event, never both.
  const scheduleChanged = sched.ok && (!sameSchedule(schedule ?? undefined, task?.schedule) || !sameTrigger(trigger ?? undefined, task?.on));
  const problem = !n ? "Give it a name." : !p ? "Say what it asks for." : agentGone ? `@${agent} isn’t an agent any more. Choose one.` : trigger?.event === "agent-done" && !agents.some((a) => a.id === trigger.agent) ? "Choose which agent’s finished requests it follows." : !sched.ok ? sched.error : passed && scheduleChanged ? "That time has passed. Choose a later one." : null;
  const pauseChanged = paused !== !!task?.paused;
  const changed = isNew || n !== task!.name || p !== task!.prompt || agent !== task!.agent || !sched.ok || scheduleChanged || pauseChanged;
  const submit = () => {
    if (!canManage || problem || !changed) return;
    const tid = isNew ? taskId(n, settings.tasks) : id;
    // Shown at once as the server will keep it: the task is its maker's for
    // good; a schedule or trigger set now, or turned back on, counts from now.
    const owner = task?.owner ?? me;
    const now = new Date().toISOString();
    const since = scheduleChanged || (pauseChanged && !paused) ? now : task?.since;
    const kept = { ...(schedule ? { schedule } : trigger ? { on: trigger } : {}), ...(owner ? { owner } : {}), ...((schedule || trigger) && since ? { since } : {}), ...(paused && (schedule || trigger) ? { paused: true } : {}) };
    const next: TaskConfig = { id: tid, name: n, prompt: p, agent, ...kept };
    const tasks = isNew ? [...settings.tasks, next] : settings.tasks.map((t) => (t.id === id ? next : t));
    // A left-out schedule stays as it was; null takes it away.
    const sent = tasks.map((t) => (t.id === tid ? { id: t.id, name: t.name, prompt: t.prompt, agent: t.agent, ...(scheduleChanged ? { schedule, on: trigger } : {}), paused: !!t.paused } : t));
    save({ ...settings, tasks }, { tasks: sent }, isNew ? `${n} added` : "Task saved");
    if (isNew) openSettings({ sub: "tasks", id: next.id });
  };
  const run = () => {
    if (!task || changed) return;
    runTask(task).catch((e: unknown) => flash(e instanceof Error ? e.message : `Couldn’t run ${task.name}.`, "problem"));
  };
  const remove = () =>
    store.set({
      modal: {
        kind: "confirm",
        title: `Delete ${task!.name}?`,
        message: "It leaves Tasks. Its runs stay in the chat, with their replies.",
        confirm: "Delete",
        destructive: true,
        run: () => {
          const tasks = settings.tasks.filter((t) => t.id !== id);
          save({ ...settings, tasks }, { tasks }, `${task!.name} deleted`);
          back();
        },
      },
    });
  const runs = isNew ? [] : runsOf([...threads, ...mainThreads], id).slice(0, 5);
  return (
    <Page
      title={isNew ? "New task" : task!.name}
      back={back}
      backLabel="Back to Tasks"
      action={
        <span className="set__actions">
          {!isNew && mayAsk && (
            // Run now sends the saved words: with changes waiting, Save comes first.
            <button type="button" className="btn btn--mini" disabled={changed} onClick={run}>
              Run now
            </button>
          )}
          {canManage && (
            <button type="button" className="btn btn--mini btn--primary" disabled={!!problem || !changed} onClick={submit}>
              {isNew ? "Add" : "Save"}
            </button>
          )}
        </span>
      }
    >
      <form
        className="ed__fields"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="ed__field">
          <span className="ed__label">Name</span>
          <input ref={nameRef} className="input" value={name} maxLength={60} disabled={!canManage} placeholder="Weekly content audit" autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="ed__field">
          <span className="ed__label">Prompt</span>
          <BlockEditor field value={prompt} onChange={setPrompt} people={mentionables} placeholder="Read every page. Leave a comment on each price that disagrees with our claims, and on each page without a description." label="Prompt" disabled={!canManage} />
          <span className="ed__help">Sent as a message from whoever runs it, so their role decides what the agent may change. Type @ to name a person or an agent.</span>
        </div>
        <div className="ed__field">
          <span className="ed__label" id="outboard-task-agent">
            Agent
          </span>
          <SelectField labelId="outboard-task-agent" label="Agent" value={agent} disabled={!canManage} placeholder="Choose an agent" options={agents.map((a) => ({ id: a.id, label: `@${a.id}` }))} onChange={setAgent} />
        </div>
        <WhenFields when={when} onChange={setWhen} disabled={!canManage} schedule={schedule} agents={agents} />
        {when.runs !== "hand" && (
          <div className="ed__field">
            <div className="set__switchrow">
              <span className="ed__label" id="outboard-task-on">
                Runs on its own
              </span>
              <Switch on={!paused} labelledBy="outboard-task-on" disabled={!canManage} onChange={(on) => setPaused(!on)} />
            </div>
            <span className="ed__help">{paused ? "Off: it keeps when it runs and does nothing until it’s back on. What it misses meanwhile never runs. Run now still works." : "Turn it off to pause it without losing when it runs."}</span>
          </div>
        )}
        {task?.owner && task.owner !== me && <span className="ed__help">Runs as @{task.owner}, who made it, so their role decides what the agent may change.</span>}
        {problem && (n || p) && <p className="form__error">{problem}</p>}
        {!canManage && <p className="set__help">{NOT_YOURS}</p>}
        {runs.length > 0 && (
          <div className="set__rows set__runs" role="group" aria-labelledby="outboard-task-runs">
            <div className="palette__section" id="outboard-task-runs">
              Recent runs
            </div>
            {runs.map((t) => (
              <Row key={t.id} icon={<Bubble />} title={publishTime(runAt(t, id))} detail={`${t.scope === "main" ? "General updates · " : ""}${runDetail(t)}`} onClick={() => openThread(t.id)} />
            ))}
          </div>
        )}
        {canManage && !isNew && (
          <div className="set__danger">
            <button type="button" className="btn btn--sm" onClick={remove}>
              Delete task
            </button>
          </div>
        )}
      </form>
    </Page>
  );
}

function PromptPage({ id }: { id: PromptId }) {
  const settings = useApp((s) => s.settings);
  const canManage = useCanManage();
  const meta = PROMPTS.find((p) => p.id === id);
  const prompt = settings?.prompts[id];
  const described = meta?.description ? settings?.prompts[meta.description] : undefined;
  const [value, setValue] = useState(prompt?.value ?? "");
  const [line, setLine] = useState(described?.value ?? "");
  const filled = useRef(!!prompt);
  useEffect(() => {
    if (filled.current || !prompt) return;
    filled.current = true;
    setValue(prompt.value);
    if (described) setLine(described.value);
  }, [prompt, described]);
  const back = () => openSettings({ sub: "tasks" });
  if (!meta) return null;
  if (!settings || !prompt) {
    return (
      <Page title={meta.title} back={back} backLabel="Back to Tasks">
        <Loading label="Loading…" />
      </Page>
    );
  }
  const t = value.trim();
  const l = line.trim();
  const changed = t !== prompt.value || (!!described && l !== described.value);
  const dId = meta.description;
  /** null puts Outboard's words back, for the prompt and its line both. */
  const commit = (words: { prompt: string; line?: string } | null) => {
    const pick = (w: string | undefined, p: { default: string }) => (w === undefined || w === p.default ? null : w);
    const next = pick(words?.prompt, prompt);
    let prompts = { ...settings.prompts, [id]: { ...prompt, value: next ?? prompt.default, custom: next !== null } };
    const patch: Partial<Record<PromptId, string | null>> = { [id]: next };
    if (dId && described) {
      const nextLine = pick(words?.line, described);
      prompts = { ...prompts, [dId]: { ...described, value: nextLine ?? described.default, custom: nextLine !== null } };
      patch[dId] = nextLine;
    }
    save({ ...settings, prompts }, { prompts: patch }, words === null ? `${meta.title} uses Outboard’s words` : `${meta.title} saved`);
    back();
  };
  const isDefault = t === prompt.default && (!described || l === described.default);
  const area = <BlockEditor field value={value} onChange={setValue} label={described ? "Prompt" : meta.title} disabled={!canManage} />;
  return (
    <Page
      title={meta.title}
      back={back}
      backLabel="Back to Tasks"
      action={
        canManage && (
          <button type="button" className="btn btn--mini btn--primary" disabled={!changed || !t || (!!described && !l)} onClick={() => commit({ prompt: t, ...(described ? { line: l } : {}) })}>
            Save
          </button>
        )
      }
    >
      <div className="ed__fields">
        <p className="set__help">Built in: {meta.when.toLowerCase()}. {meta.detail}.</p>
        {described && (
          <label className="ed__field">
            <span className="ed__label">Description</span>
            <textarea className="input set__area set__area--short" value={line} maxLength={400} rows={3} disabled={!canManage} onChange={(e) => setLine(e.target.value)} />
            <span className="ed__help">Shown when someone opens QA. Say what the check looks for, so it matches the prompt below.</span>
          </label>
        )}
        {described ? (
          <div className="ed__field">
            <span className="ed__label">Prompt</span>
            {area}
          </div>
        ) : (
          area
        )}
        <span className="ed__help">{prompt.custom || t !== prompt.default ? "Changed from Outboard’s prompt." : "Outboard’s prompt."} The format of the reply is added after it, so the result still reads.</span>
        {!canManage && <p className="set__help">{NOT_YOURS}</p>}
        {canManage && !isDefault && (
          <div className="set__danger">
            <button type="button" className="btn btn--sm" onClick={() => (prompt.custom || described?.custom ? commit(null) : (setValue(prompt.default), described && setLine(described.default)))}>
              Use Outboard’s {described ? "words" : "prompt"}
            </button>
          </div>
        )}
      </div>
    </Page>
  );
}


// ------------------------------------------------------------- theme (themes)

/** Where a developer reads how to make a theme of their own. */
const THEMES_DOCS = "https://github.com/nocodesupplyco/outboard/blob/main/packages/outboard/THEMES.md";

/** The theme, under Appearance: each person's own pick, saved to their account so it follows them to every device. */
function ThemePick() {
  const theme = useTheme();
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pref icon={<PaletteIcon />} label="Theme">
        <button ref={btn} type="button" className="set__select" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <span>{theme.name}</span>
          <ChevronDown size={12} />
        </button>
      </Pref>
      <Menu
        open={open}
        onClose={() => setOpen(false)}
        anchor={btn}
        prefer="bottom"
        align="end"
        label="Theme"
        items={[
          { kind: "label", label: "Theme" },
          { kind: "card", items: allThemes().map((t) => ({ label: t.name, ...(t.blurb ? { sub: t.blurb } : {}), checked: t.id === theme.id, onSelect: () => pickTheme(t.id) })) },
          // A theme is code, a mod in the site's repository: the docs say how to write one.
          { label: "Add a theme…", icon: <Plus />, hint: "Docs", onSelect: () => window.open(THEMES_DOCS, "_blank", "noopener") },
        ]}
      />
    </>
  );
}

/** The settings the theme drawn declares (themes), each person's own, drawn with Outboard's controls as rows under the Theme row. */
function ThemeSettings({ layout, splitPossible }: { layout: Layout; splitPossible: boolean }) {
  const theme = useTheme();
  const prefs = useApp((s) => s.prefs);
  const values = useThemeSettings();
  const dock = theme.layout === "dock";
  const own = Object.entries(theme.settings ?? {}).filter(([, d]) => settingShown(d, values));
  // A phone's sheet has no side, and only the dock floats or splits there.
  return (
    <>
      {dock && (
        <Pref icon={<LayoutIcon />} label="Layout">
          <Segmented
            label="Layout"
            value={prefs.layout}
            options={[
              { id: "split", label: "Split" },
              { id: "floating", label: "Floating" },
            ]}
            onChange={(v) => setPrefs({ layout: v })}
          />
        </Pref>
      )}
      {dock && layout !== "sheet" && !splitPossible && prefs.layout === "split" && <p className="settings__note set__prefnote">The window is too narrow to split; the panel floats until it’s wider.</p>}
      {/* Floating, the dock stands wherever it was dragged; only a split panel has a side. */}
      {dock && layout !== "sheet" && prefs.layout === "split" && (
        <Pref icon={prefs.side === "left" ? <ArrowLeft /> : <ArrowRight />} label="Side">
          <Segmented
            label="Side"
            value={prefs.side}
            options={[
              { id: "left", label: "Left" },
              { id: "right", label: "Right" },
            ]}
            onChange={(v) => setPrefs({ side: v })}
          />
        </Pref>
      )}
      {/* Every theme can be put away: its release stays as a tab at the edge (minimize.tsx). */}
      <Pref icon={<ChevronDown />} label="Dock">
        <Segmented
          label={`Dock (${MINIMIZE_KEY})`}
          value={prefs.minimized ? "min" : "open"}
          options={[
            { id: "open", label: "Open" },
            { id: "min", label: "Minimized" },
          ]}
          onChange={(v) => setMinimized(v === "min")}
        />
      </Pref>
      {layout !== "sheet" &&
        own.map(([key, def]) => (
          <Pref key={key} icon={<SettingIcon />} label={def.label}>
            <Segmented label={def.label} value={values[key]!} options={Object.entries(def.choices).map(([id, label]) => ({ id, label }))} onChange={(v) => setThemeSetting(theme.id, key, v)} />
          </Pref>
        ))}
    </>
  );
}

// ------------------------------------------------------------- you

function roleLabel(role: string): string {
  return store.get().session?.roles[role]?.label ?? role.charAt(0).toUpperCase() + role.slice(1);
}

/** Show a change to people at once: the session's list (faces, mentions) and, for me, the session's user. */
type Shown = { handle: string; name: string; role: string; avatar?: string; formerly?: string[] };

/** `myHandle`: who I was before this change, when it renames me. */
function showPeople(change: (u: Shown) => Shown | null, added: Shown[] = [], myHandle?: string): void {
  const s = store.get();
  if (!s.session) return;
  const mine = myHandle ?? s.session.user.handle;
  let me: Shown | null = null;
  const users = [
    ...s.session.users.flatMap((u) => {
      const n = change(u);
      if (n && u.handle === mine) me = n;
      return n ?? [];
    }),
    ...added,
  ];
  const m = me as Shown | null;
  store.set({ session: { ...s.session, users, ...(m ? { user: { ...s.session.user, handle: m.handle, name: m.name, role: m.role, ...(m.avatar ? { avatar: m.avatar } : {}), ...(m.avatar ? {} : { avatar: undefined }) } } : {}) } as typeof s.session });
}

/** A picture, centre-cropped to a square and drawn at 256px as WebP (PNG where the browser can't write WebP). */
async function squarePicture(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 256, 256);
    const webp = canvas.toDataURL("image/webp", 0.86);
    return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

let meQueue: Promise<unknown> = Promise.resolve();

function saveMe(change: { name?: string; handle?: string; avatar?: string | null }, done: string): void {
  const before = store.get().session;
  if (!before) return;
  const handle = before.user.handle;
  const next = change.handle ?? handle;
  showPeople((u) => (u.handle === handle ? { ...u, handle: next, ...(change.name !== undefined ? { name: change.name } : {}), ...(change.avatar !== undefined ? { avatar: change.avatar ?? undefined } : {}) } : u), [], handle);
  meQueue = meQueue.then(() =>
    getApi()
      .saveMe(change)
      .then(({ user }) => {
        showPeople((u) => (u.handle === next ? { ...u, handle: user.handle, name: user.name, ...(user.avatar ? { avatar: user.avatar } : { avatar: undefined }) } : u), [], next);
        if (user.handle !== handle) handleChanged(handle, user.handle);
        flash(done);
      })
      .catch((e: unknown) => {
        flash(e instanceof ApiError || e instanceof Error ? e.message : "Couldn’t save your profile.", "problem");
        const now = store.get().session;
        if (now) store.set({ session: { ...now, user: before.user, users: before.users } });
      }),
  );
}

function ProfilePage() {
  const session = useApp((s) => s.session);
  const [name, setName] = useState(session?.user.name ?? "");
  const [handle, setHandle] = useState(session?.user.handle ?? "");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const back = () => openSettings();
  if (!session) return null;
  const me = session.user;
  const handleIssue = handle === me.handle ? null : handleProblem(handle, me.handle, session.users, session.agents);
  const nameChanged = name.trim() !== me.name && name.trim().length > 0;
  const changed = (nameChanged || handle !== me.handle) && !handleIssue && name.trim().length > 0;
  const save = () => {
    if (!changed) return;
    saveMe({ ...(nameChanged ? { name: name.trim() } : {}), ...(handle !== me.handle ? { handle } : {}) }, handle !== me.handle ? `You’re @${handle} now` : "Name saved");
  };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    try {
      saveMe({ avatar: await squarePicture(f) }, "Picture saved");
    } catch {
      flash("That file isn’t a picture this browser can read.", "problem");
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  return (
    <Page
      title="Profile"
      back={back}
      backLabel="Back to Settings"
      action={
        <button type="button" className="btn btn--mini btn--primary" disabled={!changed} onClick={save}>
          Save
        </button>
      }
    >
      <div className="ed__fields">
        <div className="set__picture">
          <Face handle={me.handle} name={me.name} className="set__face set__face--lg" />
          <div className="set__picture-actions">
            <button type="button" className="btn btn--mini" disabled={busy} onClick={() => file.current?.click()}>
              {me.avatar ? "Change picture…" : "Choose picture…"}
            </button>
            {me.avatar && (
              <button type="button" className="btn btn--mini" onClick={() => saveMe({ avatar: null }, "Picture removed")}>
                Remove
              </button>
            )}
          </div>
          <input ref={file} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0])} />
        </div>
        <label className="ed__field">
          <span className="ed__label">Name</span>
          <input
            className="input"
            value={name}
            maxLength={60}
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
            }}
          />
        </label>
        <div className="ed__field">
          <span className="ed__label">Email</span>
          <span className="ed__fixed">{me.email}</span>
        </div>
        <label className="ed__field">
          <span className="ed__label">Handle</span>
          <HandleInput value={handle} onChange={setHandle} onEnter={save} />
          <span className={handleIssue ? "form__error" : "ed__help"}>{handleIssue ?? (handle !== me.handle ? `Your comments and mentions show @${handle || "…"}. @${me.handle} stays yours.` : "What people type to mention you.")}</span>
        </label>
        <div className="ed__field">
          <span className="ed__label">Role</span>
          <span className="ed__fixed">{roleLabel(me.role)}</span>
          <span className="ed__help">{me.can?.manage ? "You can change Outboard’s settings and who can sign in." : "An admin sets roles under Settings › Users."}</span>
        </div>
        <PasskeysField />
        <div className="set__danger">
          <button type="button" className="btn btn--sm" onClick={() => void signOut()}>
            <SignOut size={12} />
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </Page>
  );
}

/** Your passkeys: sign in with the device's screen lock; each one's
 *  public key is kept beside you in users.json. */
function PasskeysField() {
  const keys = useApp((s) => s.session?.user.passkeys) ?? [];
  const [busy, setBusy] = useState(false);
  const show = (passkeys: PasskeyInfo[]) => {
    const now = store.get().session;
    if (now) store.set({ session: { ...now, user: { ...now.user, passkeys } } });
  };
  const add = async () => {
    setBusy(true);
    try {
      show(await savePasskeyHere());
      flash("Passkey saved");
    } catch (e) {
      if (!cancelled(e)) flash(e instanceof Error ? e.message : "The passkey wasn’t saved.", "problem");
    } finally {
      setBusy(false);
    }
  };
  const remove = (k: PasskeyInfo) =>
    store.set({
      modal: {
        kind: "confirm",
        title: `Remove the passkey on ${k.name}?`,
        message: keys.length === 1 ? "It’s your only passkey: to sign in again you’ll need an emailed link, or one from an admin." : "You won’t be able to sign in with it any more.",
        confirm: "Remove",
        destructive: true,
        run: () => {
          show(keys.filter((x) => x.id !== k.id));
          getApi()
            .removePasskey(k.id)
            .then((r) => (show(r.passkeys), flash("Passkey removed")))
            .catch((e: unknown) => (show(keys), flash(e instanceof Error ? e.message : "Couldn’t remove the passkey.", "problem")));
        },
      },
    });
  return (
    <div className="ed__field">
      <span className="ed__label">Passkeys</span>
      <span className="ed__help">{keys.length ? "Sign in with Face ID, Touch ID or your device’s screen lock." : "Save one to sign in with Face ID, Touch ID or your device’s screen lock — no email needed."}</span>
      {keys.length > 0 && (
        <div className="set__keys">
          {keys.map((k) => (
            <div key={k.id} className="set__key">
              <span className="set__key-name">{k.name}</span>
              <span className="set__key-date">Added {relativeTime(k.added)}</span>
              <Tip text="Remove passkey">
                {(tip) => (
                  <button {...tip} type="button" className="icon-btn" onClick={() => remove(k)}>
                    <Trash />
                  </button>
                )}
              </Tip>
            </div>
          ))}
        </div>
      )}
      {canSavePasskey() && (
        <div className="set__picture-actions">
          <button type="button" className="btn btn--sm" disabled={busy} onClick={() => void add()}>
            {busy ? "Saving…" : "Add a passkey"}
          </button>
        </div>
      )}
    </div>
  );
}

/** A sign-in link for someone, copied to send however you like. */
async function copySignInLink(handle: string, name: string): Promise<void> {
  // Asked for inside the click, so Safari still lets the clipboard take it
  // once the link arrives — after a just-added person's save lands.
  const asked = peopleQueue.then(() => getApi().signInLink(handle));
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": asked.then(({ link }) => new Blob([link], { type: "text/plain" })) })]);
    } else await navigator.clipboard.writeText((await asked).link);
    flash(`Link for ${name} copied — it works for 7 days`);
  } catch {
    const made = await asked.catch((err: unknown) => (err instanceof Error ? err : new Error("Couldn’t make a sign-in link.")));
    if (made instanceof Error) flash(made.message, "problem");
    else store.set({ modal: { kind: "confirm", title: `Sign-in link for ${name}`, message: made.link, confirm: "Done", run: () => undefined } });
  }
}

/** Their sign-in link, emailed by Outboard's mailer: the flash says
 *  that it went, or why it didn’t. */
function emailSignInLink(handle: string): Promise<void> {
  return getApi()
    .emailSignInLink(handle)
    .then(() => flash("Sign-in link emailed"))
    .catch((e: unknown) => flash(e instanceof Error ? e.message : "The email couldn’t be sent. Copy the link and send it yourself.", "problem"));
}

// ------------------------------------------------------------- users

let peopleLoading: Promise<void> | null = null;
function loadPeople(): void {
  peopleLoading ??= getApi()
    .users()
    .then((r) => store.set({ people: r.users }))
    .catch(() => undefined)
    .finally(() => {
      peopleLoading = null;
    });
}

let peopleQueue: Promise<unknown> = Promise.resolve();

function savePeople(next: UserEntry[], done: string, then?: () => Promise<void>): void {
  const s = store.get();
  const before = { people: s.people, session: s.session };
  store.set({ people: next });
  // By who they were: an entry renamed here carries its handle before.
  const byHandle = new Map(next.map((u) => [u.was ?? u.handle, u]));
  const known = new Set((s.session?.users ?? []).map((u) => u.handle));
  const renames = next.filter((u) => u.was && u.was !== u.handle);
  showPeople(
    (u) => {
      const n = byHandle.get(u.handle);
      return n ? { ...u, handle: n.handle, name: n.name, role: n.role, ...(n.was && n.was !== n.handle ? { formerly: [...(u.formerly ?? []).filter((f) => f !== n.handle), n.was] } : {}) } : null;
    },
    next.filter((u) => !known.has(u.was ?? u.handle)).map((u) => ({ handle: u.handle, name: u.name, role: u.role })),
  );
  peopleQueue = peopleQueue.then(() =>
    getApi()
      .saveUsers(next)
      .then((r) => {
        for (const u of renames) handleChanged(u.was!, u.handle);
        store.set({ people: r.users });
        // A follow-up (emailing a new person their link) flashes for both.
        return then ? then() : flash(done);
      })
      .catch((e: unknown) => {
        flash(e instanceof ApiError || e instanceof Error ? e.message : "Couldn’t save who can sign in.", "problem");
        store.set({ people: before.people, ...(before.session ? { session: before.session } : {}) });
      }),
  );
}

function UsersPage() {
  const people = useApp((s) => s.people);
  const mail = useApp((s) => !!s.session?.mail);
  const canManage = useCanManage();
  useEffect(() => {
    if (canManage) loadPeople();
  }, [canManage]);
  return (
    <Page
      title="People"
      back={() => openSettings()}
      backLabel="Back to Settings"
      action={
        canManage && (
          <Tip text="Add person" prefer="bottom">
            {(tip) => (
              <button {...tip} type="button" className="icon-btn" disabled={!people} onClick={() => openSettings({ sub: "users", id: "new" })}>
                <Plus />
              </button>
            )}
          </Tip>
        )
      }
    >
      {!canManage ? (
        <p className="set__help">Only an admin can see and change who can sign in.</p>
      ) : (
        <>
          <p className="set__help">Who can sign in, and what their role lets them do. {mail ? "Each signs in with a passkey, or a sign-in link Outboard emails them from their page." : "Each signs in with a passkey, or a link you copy from their page and send them."}</p>
          {!people ? (
            <Loading label="Loading…" />
          ) : (
            <div className="set__rows">
              {people.map((u) => (
                <button key={u.handle} type="button" className="item" onClick={() => openSettings({ sub: "users", id: u.handle })}>
                  <Face handle={u.handle} name={u.name} picture={u.avatar ?? null} small className="set__rowface" />
                  <span className="item__text">
                    <span className="item__title">{u.name}</span>
                    <span className="item__detail">{u.email}</span>
                  </span>
                  <span className="item__hint">
                    {roleLabel(u.role)}
                    <ChevronRight size={12} aria-hidden />
                  </span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </Page>
  );
}

function UserPage({ handle }: { handle: string }) {
  const people = useApp((s) => s.people);
  const session = useApp((s) => s.session);
  const canManage = useCanManage();
  const isNew = handle === "new";
  const person = people?.find((u) => u.handle === handle);
  const roles = Object.entries(session?.roles ?? {}).map(([id, r]) => ({ id, label: r.label }));
  const fallbackRole = roles.find((r) => r.id === "editor")?.id ?? roles[0]?.id ?? "editor";
  const [name, setName] = useState(person?.name ?? "");
  const [email, setEmail] = useState(person?.email ?? "");
  const [h, setH] = useState(person?.handle ?? "");
  const [hTouched, setHTouched] = useState(false);
  const [role, setRole] = useState(person?.role ?? fallbackRole);
  const filled = useRef(!!person || isNew);
  useEffect(() => {
    if (canManage && !people) loadPeople();
  }, [canManage, people]);
  useEffect(() => {
    if (filled.current || !person) return;
    filled.current = true;
    setName(person.name);
    setEmail(person.email);
    setH(person.handle);
    setRole(person.role);
  }, [person]);
  const back = () => openSettings({ sub: "users" });
  if (!canManage) return <UsersPage />;
  if (!people) {
    return (
      <Page title="Person" back={back} backLabel="Back to Users">
        <Loading label="Loading…" />
      </Page>
    );
  }
  if (!isNew && !person) {
    return (
      <Page title="Person" back={back} backLabel="Back to Users">
        <p className="set__help">@{handle} can’t sign in any more.</p>
      </Page>
    );
  }
  const theHandle = h.trim().toLowerCase();
  const renaming = !isNew && theHandle !== handle;
  const mail = email.trim().toLowerCase();
  const others = people.filter((u) => u.handle !== handle);
  const isMe = !isNew && handle === session?.user.handle;
  const managers = (list: UserEntry[]) => list.filter((u) => session?.roles[u.role]?.manage).length;
  const { was: _was, ...kept } = person ?? ({} as Partial<UserEntry>);
  const next: UserEntry = { ...kept, email: mail, name: name.trim(), handle: theHandle, role, ...(renaming ? { was: handle } : {}) };
  const handleIssue = isNew || renaming ? handleProblem(theHandle, isNew ? "" : handle, people, session?.agents ?? []) : null;
  const list = isNew ? [...people, next] : people.map((u) => (u.handle === handle ? next : u));
  const problem = !name.trim()
    ? "Give them a name."
    : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)
      ? "Add the email they’ll sign in with."
      : others.some((u) => u.email === mail)
        ? `${mail} can sign in already.`
        : handleIssue
          ? handleIssue
          : managers(list) === 0
              ? "Someone has to stay an admin."
              : null;
  const changed = isNew || renaming || name.trim() !== person!.name || mail !== person!.email || role !== person!.role;
  const submit = () => {
    if (problem || !changed) return;
    if (!isNew) {
      savePeople(list, "Saved");
      return back();
    }
    // Added: their sign-in link goes by email when Outboard can send it,
    // and their page opens with the link to copy either way.
    if (session?.mail) savePeople(list, "", () => emailSignInLink(theHandle));
    else savePeople(list, `${next.name} can sign in. Copy their link to send it.`);
    openSettings({ sub: "users", id: theHandle });
  };
  const remove = () =>
    store.set({
      modal: {
        kind: "confirm",
        title: `Remove ${person!.name}?`,
        message: `${person!.name} is signed out and can’t sign in again. Their comments stay, under their name.`,
        confirm: "Remove",
        destructive: true,
        run: () => {
          savePeople(
            people.filter((u) => u.handle !== handle),
            `${person!.name} removed`,
          );
          back();
        },
      },
    });
  const signOutAll = () =>
    store.set({
      modal: {
        kind: "confirm",
        title: `Sign ${person!.name} out everywhere?`,
        message: `Every browser ${isMe ? "you’re" : `${person!.name} is`} signed in on, every sign-in link copied for ${isMe ? "you" : "them"} and every AI app connected as ${isMe ? "you" : "them"} stops working. Passkeys still sign in.`,
        confirm: "Sign out",
        destructive: true,
        run: () => {
          getApi()
            .signOutEverywhere(handle)
            .then(() => (isMe ? location.reload() : flash(`${person!.name} is signed out`)))
            .catch((e: unknown) => flash(e instanceof Error ? e.message : "Couldn’t sign them out.", "problem"));
        },
      },
    });
  return (
    <Page
      title={isNew ? "New person" : person!.name}
      back={back}
      backLabel="Back to Users"
      action={
        <button type="button" className="btn btn--mini btn--primary" disabled={!!problem || !changed} onClick={submit}>
          {isNew ? "Add" : "Save"}
        </button>
      }
    >
      <form
        className="ed__fields"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="ed__field">
          <span className="ed__label">Name</span>
          <input
            className="input"
            value={name}
            maxLength={60}
            autoComplete="off"
            autoFocus={isNew}
            onChange={(e) => {
              setName(e.target.value);
              if (isNew && !hTouched) setH(handleFrom(e.target.value.split(/\s+/)[0] ?? ""));
            }}
          />
        </label>
        <label className="ed__field">
          <span className="ed__label">Email</span>
          <input className="input" type="email" value={email} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="ed__field">
          <span className="ed__label">Handle</span>
          <HandleInput
            value={h}
            onChange={(v) => {
              setHTouched(true);
              setH(v);
            }}
          />
          {renaming && !handleIssue && <span className="ed__help">Their comments and mentions show @{theHandle || "…"}. @{handle} stays theirs.</span>}
        </label>
        <div className="ed__field">
          <span className="ed__label">Role</span>
          <Segmented label="Role" value={role} options={roles} onChange={setRole} />
          <span className="ed__help">{roleHelp(session?.roles[role])}</span>
        </div>
        {problem && (name.trim() || !isNew) && <p className="form__error">{problem}</p>}
        {isNew && (
          <div className="ed__field">
            <span className="ed__label">Signing in</span>
            <span className="ed__help">
              {session?.mail
                ? `Adding them emails ${/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail) ? mail : "them"} a sign-in link that works for 7 days.`
                : "Outboard can’t send email here, so copy their sign-in link from their page and send it yourself. It works for 7 days."}
            </span>
          </div>
        )}
        {!isNew && (
          <div className="ed__field">
            <span className="ed__label">Signing in</span>
            <span className="ed__help">
              {person!.passkeys ? `${person!.passkeys} ${person!.passkeys === 1 ? "passkey" : "passkeys"} saved. ` : "No passkey saved yet. "}A sign-in link works for 7 days, until they save a passkey.
            </span>
            <div className="set__picture-actions">
              {session?.mail && (
                <button type="button" className="btn btn--sm" onClick={() => void peopleQueue.then(() => emailSignInLink(handle))}>
                  <MailIcon size={12} />
                  <span>Email sign-in link</span>
                </button>
              )}
              <button type="button" className="btn btn--sm" onClick={() => void copySignInLink(handle, person!.name)}>
                <LinkIcon size={12} />
                <span>Copy sign-in link</span>
              </button>
            </div>
          </div>
        )}
        {!isNew && (
          <div className="ed__field">
            <span className="ed__label">Access</span>
            <span className="ed__help">{isMe ? "Sign out on every device, this one too." : "Sign them out on every device, or remove them so they can’t sign in."}</span>
            <div className="set__picture-actions">
              <button type="button" className="btn btn--sm" onClick={signOutAll}>
                <SignOut size={12} />
                <span>Sign out everywhere</span>
              </button>
              {!isMe && (
                <button type="button" className="btn btn--sm" onClick={remove}>
                  Remove person
                </button>
              )}
            </div>
          </div>
        )}
      </form>
    </Page>
  );
}

/** What a role lets someone do, in a sentence. */
function roleHelp(r: { edit: boolean; agent: string; publish: boolean; manage: boolean } | undefined): string {
  if (!r) return "";
  const can = [r.edit ? "edit the site and start releases" : "comment", r.agent === "anything" ? "ask agents for any change" : r.agent === "content" ? "ask agents to change content" : null, r.publish ? "publish" : null, r.manage ? "change Outboard’s settings and who can sign in" : null].filter(Boolean) as string[];
  return `Can ${can.length > 1 ? `${can.slice(0, -1).join(", ")} and ${can.at(-1)}` : can[0]}.`;
}
