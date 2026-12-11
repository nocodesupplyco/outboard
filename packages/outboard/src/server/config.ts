// outboard.json and users.json (contracts §1), with the defaults the
// contract names. Both are read through the store, so a release branch can
// carry its own settings; a missing or broken file falls back to defaults
// (users: nobody) and says so once on the console.

import { MAX_PASSKEYS, normalizePasskeys } from "./passkey.js";
import { AGENT_ICONS, NOTIFICATION_KINDS, type AgentConfig, type OutboardConfig, type EndedSession, type NotificationKind, type Passkey, type PromptId, type Prompts, type PublicUser, type RoleConfig, type SiteLogo, type TaskConfig, type User, type UsersFile } from "./types.js";
import { parseSchedule, sameSchedule, startingOn } from "./schedule.js";
import { parseTrigger, sameTrigger } from "./triggers.js";
import { renameMentions } from "./handles.js";
import { parseTheme, THEME_NAME, THEME_TOKENS, themeValues, type ThemeKey } from "./theme.js";
import { parseUi } from "./ui.js";
import { parseCollections } from "./collection-config.js";

export const DEFAULT_TAGS = ["copy", "design", "bug", "seo", "a11y", "content", "layout"];

export const DEFAULT_ROLES: OutboardConfig["roles"] = {
  admin: { label: "Admin", edit: true, agent: "anything", publish: true, manage: true },
  editor: { label: "Editor", edit: true, agent: "anything", publish: true, manage: false },
  commenter: { label: "Commenter", edit: false, agent: "content", publish: false, manage: false },
};

/** A role nobody configured, or a user whose role is not in the list: a commenter. */
export const FALLBACK_ROLE: RoleConfig = { ...DEFAULT_ROLES.commenter!, label: "Commenter" };

/** A configured role: unset permissions take the default role of the same
 *  name's, else a commenter's — so `{ "label": "Editor" }` still edits. */
export function normalizeRole(name: string, raw: Record<string, unknown>): RoleConfig {
  const base = DEFAULT_ROLES[name] ?? FALLBACK_ROLE;
  const agent = raw.agent === "none" || raw.agent === "content" || raw.agent === "anything" ? raw.agent : base.agent;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    label: str(raw.label, name === base.label.toLowerCase() ? base.label : name),
    edit: bool(raw.edit, base.edit),
    agent,
    publish: bool(raw.publish, base.publish),
    manage: bool(raw.manage, base.manage),
  };
}

/** outboard.json is read on every request; a thing wrong in it is said once. */
const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  if (warned.size < 200) warned.add(message);
  console.warn(`[outboard] ${message}`);
}

/** What a user's role allows. */
export function roleOf(config: OutboardConfig, user: { role: string }): RoleConfig {
  return Object.hasOwn(config.roles, user.role) ? config.roles[user.role]! : FALLBACK_ROLE;
}

export const DEFAULT_AGENT: AgentConfig = { id: "claude", name: "Claude", context: "", skills: [] };

export /** A model's id as a provider names it: `claude-sonnet-5-5`, `claude-haiku-5-5`. */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const HANDLE = /^[a-z0-9-]+$/;

export function defaultConfig(site?: Partial<OutboardConfig["site"]>): OutboardConfig {
  return {
    $schema: "outboard/v0.1",
    site: { name: site?.name ?? "Site", url: site?.url ?? "" },
    agents: [{ ...DEFAULT_AGENT }],
    roles: { ...DEFAULT_ROLES },
    tags: [...DEFAULT_TAGS],
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback: string): string => (typeof v === "string" ? v : fallback);

/** An image the sign-in page may show: a path on the site (not `//`) or an https URL. */
const LOGO_SRC = /^(\/(?!\/)[^\s"'<>]{0,500}|https:\/\/[^\s"'<>]{1,500})$/;

/** outboard.json's `site.logo`: one image, or one per colour scheme; anything else warned and left out. */
export function parseLogo(raw: unknown, warn: (message: string) => void = () => {}): SiteLogo | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === "string" && LOGO_SRC.test(raw)) return raw;
  if (isRecord(raw) && typeof raw.light === "string" && typeof raw.dark === "string" && LOGO_SRC.test(raw.light) && LOGO_SRC.test(raw.dark)) return { light: raw.light, dark: raw.dark };
  warn('outboard.json › site.logo must be a path on the site ("/logo.svg"), an https URL, or { "light": …, "dark": … }; the sign-in page shows the site\'s name.');
  return undefined;
}

/** outboard.json → a complete config. Unknown keys are ignored; bad entries dropped. */
export function normalizeConfig(raw: unknown, site?: Partial<OutboardConfig["site"]>): OutboardConfig {
  const base = defaultConfig(site);
  if (!isRecord(raw)) return base;
  const siteRaw = isRecord(raw.site) ? raw.site : {};
  const agents: AgentConfig[] = Array.isArray(raw.agents)
    ? raw.agents.filter(isRecord).flatMap((a) => {
        const id = str(a.id, "").toLowerCase();
        if (!HANDLE.test(id)) return [];
        const formerly = normalizeFormerly(a.formerly, id);
        return [
          {
            id,
            name: str(a.name, id),
            context: str(a.context, ""),
            skills: Array.isArray(a.skills) ? a.skills.filter((s): s is string => typeof s === "string") : [],
            ...(a.runtime === "builtin" || a.runtime === "session" ? { runtime: a.runtime } : {}),
            ...(a.default === true ? { default: true } : {}),
            ...(typeof a.model === "string" && a.model.trim() ? { model: a.model.trim() } : {}),
            ...(typeof a.quickModel === "string" && a.quickModel.trim() ? { quickModel: a.quickModel.trim() } : {}),
            ...(agentAvatar(a.avatar, [id, ...formerly]) ? { avatar: a.avatar as string } : {}),
            ...(typeof a.tokensFrom === "string" && !Number.isNaN(Date.parse(a.tokensFrom)) ? { tokensFrom: a.tokensFrom } : {}),
            ...(formerly.length ? { formerly } : {}),
          },
        ];
      })
    : base.agents;
  // One default at most: the first marked.
  agents.forEach((a, i) => {
    if (a.default && agents.findIndex((x) => x.default) !== i) delete a.default;
  });
  const roles: OutboardConfig["roles"] = isRecord(raw.roles)
    ? Object.fromEntries(Object.entries(raw.roles).filter(([, v]) => isRecord(v)).map(([k, v]) => [k, normalizeRole(k, v as Record<string, unknown>)]))
    : base.roles;
  const prompts = normalizePrompts(raw.prompts);
  const tasks = normalizeTasks(raw.tasks);
  const theme = parseTheme(raw.theme, warnOnce);
  const ui = parseUi(raw.ui, warnOnce);
  const logo = parseLogo(siteRaw.logo, warnOnce);
  const collections = parseCollections(raw.collections, warnOnce);
  const tags = Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string").map(normalizeTag).filter((t): t is string => t !== null) : base.tags;
  return {
    $schema: "outboard/v0.1",
    site: { name: str(siteRaw.name, base.site.name), url: str(siteRaw.url, base.site.url), ...(logo ? { logo } : {}) },
    agents: agents.length > 0 ? agents : base.agents,
    roles: Object.keys(roles).length > 0 ? roles : base.roles,
    tags,
    ...(Object.keys(prompts).length > 0 ? { prompts } : {}),
    ...(Object.keys(theme).length > 0 ? { theme } : {}),
    ...(tasks.length > 0 ? { tasks } : {}),
    ...(Object.keys(ui).length > 0 ? { ui } : {}),
    ...(isRecord(raw.siteSettings) && Object.keys(raw.siteSettings).length > 0 ? { siteSettings: raw.siteSettings } : {}),
    ...(collections.length > 0 ? { collections } : {}),
  };
}

// -- tasks ----------------------------------------------------------------

export const MAX_TASKS = 24;
export const MAX_TASK_NAME = 60;

/** `tasks` in outboard.json: each with a handle-like id (once), a name, words
 *  and an agent's id; anything else is dropped. An agent removed since is
 *  kept as written: the task's page says so, and Run now refuses. */
export function normalizeTasks(raw: unknown): TaskConfig[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TaskConfig[] = [];
  for (const t of raw) {
    if (!isRecord(t)) continue;
    const id = str(t.id, "").trim().toLowerCase();
    const prompt = str(t.prompt, "").trim().slice(0, MAX_PROMPT);
    const agent = str(t.agent, "").trim().toLowerCase();
    if (!HANDLE.test(id) || id.length > 40 || seen.has(id) || !prompt || !HANDLE.test(agent)) continue;
    seen.add(id);
    // A schedule that doesn't parse leaves the task to Run now; one with no owner never runs.
    const schedule = t.schedule === undefined ? null : parseSchedule(t.schedule);
    if (schedule && !schedule.ok) warnOnce(`outboard.json › tasks › ${id}: ${schedule.error} It runs by hand until that's fixed.`);
    const on = t.on === undefined ? null : parseTrigger(t.on);
    if (on && !on.ok) warnOnce(`outboard.json › tasks › ${id}: ${on.error} It runs by hand until that's fixed.`);
    const owner = str(t.owner, "").trim().toLowerCase();
    const since = typeof t.since === "string" && !Number.isNaN(Date.parse(t.since)) ? t.since : undefined;
    out.push({ id, name: str(t.name, id).trim().slice(0, MAX_TASK_NAME) || id, prompt, agent, ...(schedule?.ok ? { schedule: schedule.schedule } : on?.ok ? { on: on.trigger } : {}), ...(HANDLE.test(owner) ? { owner } : {}), ...(since ? { since } : {}), ...(t.paused === true ? { paused: true } : {}) });
    if (out.length === MAX_TASKS) break;
  }
  return out;
}

// -- prompts ------------------------------------------------------------

/** Outboard's own words for each prompt a site can change: the judgement only —
 *  the format the reply must take is added after them, and can't be edited. */
export const DEFAULT_PROMPTS: Record<PromptId, string> = {
  qa: "You proofread web pages. List only clear spelling mistakes, typos and grammar errors — never style preferences, brand names, product names or deliberate fragments.",
  qaDescription: "Checks for broken links and images, missing titles and descriptions, image text, and typos. Each problem becomes a comment.",
  tagging: "You tag website feedback comments.",
  rewrites: "You suggest other ways to say a piece of a website's copy. Keep its meaning and its facts; make each version clear, specific and easy to read.",
};

export const PROMPT_IDS = Object.keys(DEFAULT_PROMPTS) as PromptId[];
export const MAX_PROMPT = 8000;

/** `prompts` in outboard.json: known ids with words in them; a prompt the same as the default is dropped. */
export function normalizePrompts(raw: unknown): Prompts {
  if (!isRecord(raw)) return {};
  const out: Prompts = {};
  for (const id of PROMPT_IDS) {
    const v = raw[id];
    if (typeof v !== "string") continue;
    const t = v.trim().slice(0, MAX_PROMPT);
    if (t && t !== DEFAULT_PROMPTS[id]) out[id] = t;
  }
  return out;
}

/** The words a prompt runs with: the site's, else Outboard's. */
export function promptFor(config: OutboardConfig | undefined, id: PromptId): string {
  return config?.prompts?.[id] ?? DEFAULT_PROMPTS[id];
}

// -- editing outboard.json from Settings ------------------------------------

export const MAX_AGENT_NAME = 40;
export const MAX_AGENT_CONTEXT = 8000;
export const MAX_AGENTS = 12;

/** What Settings may change in outboard.json: the agents people mention, and the prompts. */
export interface SettingsPatch {
  agents?: unknown;
  /** A prompt's words; null or empty puts the default back. */
  prompts?: Record<string, unknown>;
  /** The theme's colours, corners and spacing; null puts Outboard's
   *  back. Fonts are set in outboard.json by hand and are kept as written. */
  theme?: unknown;
  /** The site's tasks, whole; an empty list removes them. */
  tasks?: unknown;
  /** The site's own Settings pages: each page's value by its id, null to clear it. */
  siteSettings?: unknown;
}

/** A site Settings page's id: what `defineOutboard({ settings })` names it. */
const SITE_PAGE = /^[a-z][a-z0-9-]{0,39}$/;
/** How much one page may keep in outboard.json, as JSON. */
export const MAX_SITE_SETTING = 16_384;
const MAX_SITE_PAGES = 40;

/** A site's own settings may be anything JSON writes, kept as it is. */
const jsonValue = (v: unknown, depth = 0): boolean =>
  depth < 12 && (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (Array.isArray(v) ? v.every((x) => jsonValue(x, depth + 1)) : isRecord(v) && Object.values(v).every((x) => jsonValue(x, depth + 1))));

/** A settings change, checked: a message for the person when it can't be saved.
 *  `also`: files beside outboard.json the same commit changes (null deletes). */
export type PatchResult = { ok: true; raw: Record<string, unknown>; also?: { name: string; bytes: Uint8Array | null }[] } | { ok: false; error: string };

/** An agent's face as outboard.json may hold it: one of AGENT_ICONS, or
 *  its own picture in `avatars/` — `<id>-<hash>.<webp|png>`. */
export function agentAvatar(v: unknown, ids: string | readonly string[]): boolean {
  if (typeof v !== "string") return false;
  if ((AGENT_ICONS as readonly string[]).includes(v)) return true;
  // A picture is named by the handle it was saved under: a renamed agent keeps it.
  return AVATAR_FILE.test(v) && (typeof ids === "string" ? [ids] : ids).some((id) => v.startsWith(`${id}-`) && /^[0-9a-f]{8}\./.test(v.slice(id.length + 1)));
}

/** Every handle the agents hold: each one's now and its former ones,
 *  which stay its own — no person and no other agent may take them. */
export function agentHandles(agents: readonly Pick<AgentConfig, "id" | "formerly">[]): string[] {
  return agents.flatMap((a) => [a.id, ...(a.formerly ?? [])]);
}

/**
 * Apply a change from Settings to outboard.json as written (`raw`), keeping
 * every key and every agent field Settings doesn't edit. Agents: each has a
 * handle (lowercase words and hyphens, never a person's), a name and its
 * instructions (`context`); at least one, at most MAX_AGENTS.
 */
export function patchConfig(raw: unknown, patch: SettingsPatch, people: readonly string[], who: { by?: string; now?: string } = {}): PatchResult {
  const next: Record<string, unknown> = isRecord(raw) ? { ...raw } : { $schema: "outboard/v0.1" };
  const also: { name: string; bytes: Uint8Array | null }[] = [];
  if (patch.agents !== undefined) {
    if (!Array.isArray(patch.agents)) return { ok: false, error: "`agents` must be a list." };
    if (patch.agents.length === 0) return { ok: false, error: "Keep at least one agent: comments that mention none still need one to work them." };
    if (patch.agents.length > MAX_AGENTS) return { ok: false, error: `At most ${MAX_AGENTS} agents.` };
    // An agent only the defaults name is written out, so a rename has something to keep.
    const listed = Array.isArray(next.agents) ? next.agents.filter(isRecord) : normalizeConfig(next).agents.map((a) => ({ ...a }) as Record<string, unknown>);
    const before = new Map(listed.map((a) => [String(a.id ?? "").toLowerCase(), a]));
    // A handle an agent had before stays that agent's: only it can take it back.
    const formerOf = new Map<string, string>();
    for (const [h, a] of before) for (const f of normalizeFormerly(a.formerly, h)) formerOf.set(f, h);
    const taken = new Set(people);
    const seen = new Set<string>();
    const renames = new Map<string, string>();
    const agents: Record<string, unknown>[] = [];
    for (const a of patch.agents) {
      if (!isRecord(a)) return { ok: false, error: "Each agent must be an object." };
      const id = str(a.id, "").trim().toLowerCase();
      // Renamed in Settings: sent with `was`, its handle before, so it keeps everything else.
      const was = typeof a.was === "string" && before.has(a.was.trim().toLowerCase()) ? a.was.trim().toLowerCase() : id;
      const name = str(a.name, "").trim();
      const context = str(a.context, "").trim();
      if (!HANDLE.test(id) || id.length > 32) return { ok: false, error: `“${id || "(empty)"}” can’t be a handle: use lowercase letters, numbers and hyphens, up to 32.` };
      if (taken.has(id)) return { ok: false, error: `@${id} is a person’s handle already.` };
      if (seen.has(id)) return { ok: false, error: `Two agents can’t both be @${id}.` };
      const owner = formerOf.get(id);
      if (owner !== undefined && owner !== was) return { ok: false, error: `@${id} was ${str(before.get(owner)?.name, "another agent")}’s, and its old comments still use it.` };
      if (!name) return { ok: false, error: `Give @${id} a name.` };
      if (name.length > MAX_AGENT_NAME) return { ok: false, error: `A name is at most ${MAX_AGENT_NAME} characters.` };
      if (context.length > MAX_AGENT_CONTEXT) return { ok: false, error: `Instructions are at most ${MAX_AGENT_CONTEXT} characters.` };
      // Its face: left out keeps it, null or "" puts the robot back.
      const formerly = was === id ? normalizeFormerly(before.get(id)?.formerly, id) : [...normalizeFormerly(before.get(was)?.formerly, id), was].filter((h, i, all) => h !== id && all.indexOf(h) === i).slice(-MAX_FORMERLY);
      const avatar = a.avatar === undefined ? before.get(was)?.avatar : a.avatar === null || a.avatar === "" ? undefined : a.avatar;
      if (avatar !== undefined && !agentAvatar(avatar, [id, ...formerly])) return { ok: false, error: `@${id}’s face must be one of Outboard’s icons or its own picture.` };
      // The skills it keeps to, by name: none named uses them all. Left out keeps them.
      let skills: string[] | undefined;
      if (a.skills !== undefined) {
        if (!Array.isArray(a.skills) || a.skills.length > 64 || !a.skills.every((k) => typeof k === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(k) && k.length <= 64)) return { ok: false, error: `@${id}’s skills must be a list of skill names.` };
        skills = [...new Set(a.skills as string[])];
      }
      // Its thinking and quick models: left out keeps them, null or "" goes back to the default (the writer's, and its quick model); a quick model of `off` is no quick path.
      const models: Partial<Record<"model" | "quickModel", string | null>> = {};
      for (const key of ["model", "quickModel"] as const) {
        const v = a[key];
        if (v === undefined) continue;
        if (v !== null && (typeof v !== "string" || (v.trim() !== "" && !MODEL_ID.test(v.trim())))) return { ok: false, error: `@${id}’s ${key === "model" ? "thinking" : "quick"} model must be a model’s id.` };
        models[key] = typeof v === "string" && v.trim() ? v.trim() : null;
      }
      seen.add(id);
      if (was !== id) renames.set(was, id);
      // Fields Settings doesn't show (runtime, tokensFrom) are kept as written; a decision model is no longer one.
      const { avatar: _old, formerly: _f, was: _w, decisionModel: _retired, ...kept } = (before.get(was) ?? { skills: [] }) as Record<string, unknown>;
      const agent: Record<string, unknown> = { ...kept, id, name, context, ...(skills !== undefined ? { skills } : {}), ...(avatar !== undefined ? { avatar } : {}), ...(formerly.length ? { formerly } : {}) };
      for (const [key, v] of Object.entries(models) as ["model" | "quickModel", string | null][]) {
        if (v === null) delete agent[key];
        else agent[key] = v;
      }
      // The default agent: left out keeps it; true marks this one, anything else unmarks it.
      if (a.default !== undefined) {
        if (a.default === true) agent.default = true;
        else delete agent.default;
      }
      agents.push(agent);
    }
    // One default at most: the first marked. A lone agent needs no mark.
    const marked = agents.findIndex((x) => x.default === true);
    agents.forEach((x, i) => {
      if (i !== marked || agents.length < 2) delete x.default;
    });
    // One agent can't take a handle another gives up in the same save: the old comments would read as it.
    for (const [from] of renames) if (seen.has(from)) return { ok: false, error: `@${from} was ${str(before.get(from)?.name, "another agent")}’s, and its old comments still use it.` };
    // Words that @ a renamed agent name it as it is now: roles,
    // task prompts and Outboard's prompts, so "mention @voice" keeps working.
    if (renames.size) {
      for (const a of agents) if (typeof a.context === "string") a.context = renameMentions(a.context, renames);
      const retext = (t: unknown) => (isRecord(t) ? { ...t, ...(typeof t.prompt === "string" ? { prompt: renameMentions(t.prompt, renames) } : {}), ...(isRecord(t.on) && typeof t.on.agent === "string" && renames.has(t.on.agent.trim().toLowerCase()) ? { on: { ...t.on, agent: renames.get(t.on.agent.trim().toLowerCase()) } } : {}) } : t);
      if (Array.isArray(next.tasks)) next.tasks = next.tasks.map(retext);
      if (Array.isArray(patch.tasks)) patch = { ...patch, tasks: patch.tasks.map(retext) };
      if (isRecord(next.prompts)) next.prompts = Object.fromEntries(Object.entries(next.prompts).map(([k, v]) => [k, typeof v === "string" ? renameMentions(v, renames) : v]));
    }
    next.agents = agents;
    // outboard.json's own lines that name a renamed agent follow it, in the same commit.
    if (renames.size && Array.isArray(next.tasks)) next.tasks = next.tasks.map((t) => (isRecord(t) && renames.has(String(t.agent ?? "").toLowerCase()) ? { ...t, agent: renames.get(String(t.agent).toLowerCase()) } : t));
    if (renames.size && Array.isArray(patch.tasks)) patch = { ...patch, tasks: patch.tasks.map((t) => (isRecord(t) && renames.has(String(t.agent ?? "").trim().toLowerCase()) ? { ...t, agent: renames.get(String(t.agent).trim().toLowerCase()) } : t)) };
    // A picture no agent shows any more leaves avatars/ in the same commit.
    const showing = new Set(agents.map((a) => a.avatar));
    for (const a of before.values()) {
      if (typeof a.avatar === "string" && AVATAR_FILE.test(a.avatar) && !showing.has(a.avatar)) also.push({ name: `avatars/${a.avatar}`, bytes: null });
    }
  }
  if (patch.siteSettings !== undefined) {
    if (!isRecord(patch.siteSettings)) return { ok: false, error: "`siteSettings` must be an object, by page." };
    const kept: Record<string, unknown> = isRecord(next.siteSettings) ? { ...next.siteSettings } : {};
    for (const [id, v] of Object.entries(patch.siteSettings)) {
      if (!SITE_PAGE.test(id)) return { ok: false, error: `“${id}” can’t name a settings page: use lowercase letters, digits and dashes.` };
      if (v === null) {
        delete kept[id];
        continue;
      }
      if (!jsonValue(v)) return { ok: false, error: `The ${id} page’s settings must be plain JSON.` };
      if (JSON.stringify(v).length > MAX_SITE_SETTING) return { ok: false, error: `The ${id} page’s settings are too large: at most ${MAX_SITE_SETTING / 1024} KB.` };
      kept[id] = v;
    }
    if (Object.keys(kept).length > MAX_SITE_PAGES) return { ok: false, error: `At most ${MAX_SITE_PAGES} settings pages keep values.` };
    if (Object.keys(kept).length) next.siteSettings = kept;
    else delete next.siteSettings;
  }
  if (patch.prompts !== undefined) {
    if (!isRecord(patch.prompts)) return { ok: false, error: "`prompts` must be an object." };
    const prompts: Record<string, unknown> = isRecord(next.prompts) ? { ...next.prompts } : {};
    for (const [id, v] of Object.entries(patch.prompts)) {
      if (!(PROMPT_IDS as string[]).includes(id)) return { ok: false, error: `There is no prompt “${id}”.` };
      if (v !== null && typeof v !== "string") return { ok: false, error: "A prompt is words, or null for the default." };
      const t = typeof v === "string" ? v.trim() : "";
      if (t.length > MAX_PROMPT) return { ok: false, error: `A prompt is at most ${MAX_PROMPT} characters.` };
      if (!t || t === DEFAULT_PROMPTS[id as PromptId]) delete prompts[id];
      else prompts[id] = t;
    }
    if (Object.keys(prompts).length > 0) next.prompts = prompts;
    else delete next.prompts;
  }
  if (patch.tasks !== undefined) {
    if (!Array.isArray(patch.tasks)) return { ok: false, error: "`tasks` must be a list." };
    if (patch.tasks.length > MAX_TASKS) return { ok: false, error: `At most ${MAX_TASKS} tasks.` };
    const agentIds = new Set((Array.isArray(next.agents) ? next.agents : []).filter(isRecord).map((a) => String(a.id ?? "").toLowerCase()));
    const before = new Map((Array.isArray(next.tasks) ? next.tasks : []).filter(isRecord).map((t) => [String(t.id ?? "").toLowerCase(), t]));
    const seen = new Set<string>();
    const tasks: Record<string, unknown>[] = [];
    for (const t of patch.tasks) {
      if (!isRecord(t)) return { ok: false, error: "Each task must be an object." };
      const id = str(t.id, "").trim().toLowerCase();
      const name = str(t.name, "").trim();
      const prompt = str(t.prompt, "").trim();
      const agent = str(t.agent, "").trim().toLowerCase();
      if (!HANDLE.test(id) || id.length > 40) return { ok: false, error: `“${id || "(empty)"}” can’t name a task: use lowercase letters, numbers and hyphens, up to 40.` };
      if (seen.has(id)) return { ok: false, error: `Two tasks can’t both be “${id}”.` };
      if (!name) return { ok: false, error: "Give the task a name." };
      if (name.length > MAX_TASK_NAME) return { ok: false, error: `A task’s name is at most ${MAX_TASK_NAME} characters.` };
      if (!prompt) return { ok: false, error: `Say what “${name}” asks for.` };
      if (prompt.length > MAX_PROMPT) return { ok: false, error: `A task’s words are at most ${MAX_PROMPT} characters.` };
      // An agent that stays as it was may have been removed since; a new choice must exist.
      if (!agentIds.has(agent) && str(before.get(id)?.agent, "") !== agent) return { ok: false, error: `There’s no agent @${agent || "(none)"}.` };
      seen.add(id);
      // Its schedule: left out keeps it, null takes it away. A new or
      // changed one counts from now: earlier slots never run.
      const was = before.get(id);
      const old = was?.schedule === undefined ? undefined : parseSchedule(was.schedule);
      let schedule = old?.ok ? old.schedule : undefined;
      let owner = str(was?.owner, "") || undefined;
      let since = str(was?.since, "") || undefined;
      const oldOn = was?.on === undefined ? undefined : parseTrigger(was.on);
      let on = oldOn?.ok ? oldOn.trigger : undefined;
      if (t.schedule === null) schedule = undefined;
      if (t.on === null) on = undefined;
      // Its owner is whoever made it, for good: its runs are their
      // message, whoever changes it later. A task made before owners were
      // kept takes the first person who sets when it runs.
      if (!was && who.by) owner = who.by;
      if (!schedule && !on) since = undefined;
      const setNow = () => {
        if (!who.by && !owner) return false;
        owner ??= who.by;
        since = who.now ?? new Date().toISOString();
        return true;
      };
      // Paused: it keeps its schedule or trigger and runs nothing.
      // Turned back on, it starts from now: what it missed never runs.
      let paused = was?.paused === true;
      if (typeof t.paused === "boolean" && t.paused !== paused) {
        paused = t.paused;
        if (!paused && (schedule || on) && !setNow()) return { ok: false, error: "Only a person can turn a task back on." };
      }
      // Its trigger, like its schedule: a new or changed one is whoever saved it's, from now.
      if (t.on !== undefined && t.on !== null) {
        const parsed = parseTrigger(t.on);
        if (!parsed.ok) return { ok: false, error: `${name}: ${parsed.error}` };
        if (parsed.trigger.agent && !agentIds.has(parsed.trigger.agent) && parsed.trigger.agent !== on?.agent) return { ok: false, error: `${name}: there’s no agent @${parsed.trigger.agent}.` };
        if (!sameTrigger(parsed.trigger, on) || !owner) {
          if (!setNow()) return { ok: false, error: "Only a person can set when a task runs." };
        }
        on = parsed.trigger;
      }
      if (t.schedule === null) {
        /* taken away above */
      } else if (t.schedule !== undefined) {
        const parsed = parseSchedule(t.schedule);
        if (!parsed.ok) return { ok: false, error: `${name}: ${parsed.error}` };
        // A start left out is the one it had.
        const had = schedule && "start" in schedule ? schedule.start : undefined;
        const sent = !("once" in parsed.schedule) && !parsed.schedule.start && had ? { ...parsed.schedule, start: had } : parsed.schedule;
        if (!sameSchedule(sent, schedule) || !owner) {
          if (!setNow()) return { ok: false, error: "Only a person can set a schedule." };
          // It begins on the day chosen, or today: never before the day it's set.
          schedule = startingOn(sent, Date.parse(since!), had);
        }
      }
      if (schedule && on) return { ok: false, error: `${name} runs on a schedule or after something happens, not both.` };
      // Fields Settings doesn't show are kept as written.
      const { schedule: _s, on: _t, owner: _o, since: _n, paused: _p, ...kept } = was ?? {};
      tasks.push({ ...kept, id, name, prompt, agent, ...(schedule ? { schedule } : {}), ...(on ? { on } : {}), ...(owner ? { owner } : {}), ...(since ? { since } : {}), ...(paused ? { paused: true } : {}) });
    }
    if (tasks.length > 0) next.tasks = tasks;
    else delete next.tasks;
  }
  if (patch.theme !== undefined) {
    // Fonts stay a change made in code: fallbacks and legibility at
    // Outboard's small sizes are a deliberate choice, so Settings keeps them as written.
    const font = isRecord(next.theme) && isRecord(next.theme.font) ? next.theme.font : undefined;
    let theme: Record<string, unknown> = {};
    // Settings picks the theme by name (themes): the tokens outboard.json sets stay as written.
    const onlyName = isRecord(patch.theme) && Object.keys(patch.theme).length === 1 && "name" in patch.theme;
    if (onlyName) {
      const name = (patch.theme as Record<string, unknown>).name;
      if (name !== null && (typeof name !== "string" || !THEME_NAME.test(name))) return { ok: false, error: "A theme’s name is lowercase letters, digits and dashes." };
      const { name: _was, ...rest } = isRecord(next.theme) ? next.theme : {};
      theme = { ...(name && name !== "harbor" ? { name } : {}), ...rest };
    } else if (patch.theme !== null) {
      if (!isRecord(patch.theme)) return { ok: false, error: "`theme` must be an object, or null for Outboard’s own." };
      if (patch.theme.font !== undefined) return { ok: false, error: "Fonts are set in outboard.json, not from Settings." };
      const problems: string[] = [];
      const parsed = parseTheme(patch.theme, (m) => problems.push(m));
      if (problems.length) return { ok: false, error: problems[0]!.replace(/^outboard\.json › /, "").replace(/; Outboard's own value stands\.$/, ".") };
      // A value the same as Outboard's own isn't written: outboard.json holds only what the site changed.
      for (const [key, v] of Object.entries(themeValues(parsed)) as [ThemeKey, string][]) {
        if (v === THEME_TOKENS[key][1]) continue;
        const [group, name] = key.split(".") as [string, string];
        const g = (theme[group] ??= {}) as Record<string, unknown>;
        g[name] = (parsed as Record<string, Record<string, unknown>>)[group]![name];
      }
    }
    if (font && !onlyName) theme.font = font;
    // A colour change from an older Settings keeps the theme picked.
    if (!onlyName && patch.theme !== null && isRecord(next.theme) && typeof next.theme.name === "string") theme = { name: next.theme.name, ...theme };
    if (Object.keys(theme).length > 0) next.theme = theme;
    else delete next.theme;
  }
  return { ok: true, raw: next, ...(also.length ? { also } : {}) };
}

/** users.json → the users who may sign in. Handles that collide with an agent id or another user are dropped. */
export function normalizeUsers(raw: unknown, agents: AgentConfig[]): User[] {
  if (!isRecord(raw) || !Array.isArray(raw.users)) return [];
  const agentIds = new Set(agents.map((a) => a.id));
  const seenHandles = new Set<string>();
  const seenEmails = new Set<string>();
  const users: User[] = [];
  for (const u of raw.users) {
    if (!isRecord(u)) continue;
    const email = str(u.email, "").trim().toLowerCase();
    const handle = str(u.handle, "").trim().toLowerCase();
    if (!email.includes("@") || !HANDLE.test(handle) || agentIds.has(handle) || seenHandles.has(handle) || seenEmails.has(email)) continue;
    seenHandles.add(handle);
    seenEmails.add(email);
    const tokensFrom = typeof u.tokensFrom === "string" && !Number.isNaN(Date.parse(u.tokensFrom)) ? u.tokensFrom : undefined;
    const sessionsEnded = normalizeEnded(u.sessionsEnded);
    const avatar = typeof u.avatar === "string" && AVATAR_FILE.test(u.avatar) ? u.avatar : undefined;
    const passkeys = normalizePasskeys(u.passkeys);
    const muted = normalizeMuted(u.muted);
    const formerly = normalizeFormerly(u.formerly, handle);
    const theme = typeof u.theme === "string" && THEME_NAME.test(u.theme) ? u.theme : undefined;
    const themeSettings = normalizeThemeSettings(u.themeSettings);
    users.push({ email, handle, name: str(u.name, handle), role: str(u.role, "commenter"), ...(tokensFrom ? { tokensFrom } : {}), ...(sessionsEnded.length ? { sessionsEnded } : {}), ...(avatar ? { avatar } : {}), ...(passkeys.length ? { passkeys } : {}), ...(muted.length ? { muted } : {}), ...(formerly.length ? { formerly } : {}), ...(theme ? { theme } : {}), ...(Object.keys(themeSettings).length ? { themeSettings } : {}) });
  }
  // A former handle that is someone's (or an agent's) current one, or was
  // two people's, names nobody: it can't be told apart.
  const current = new Set([...users.map((u) => u.handle), ...agentIds]);
  const claimed = new Map<string, number>();
  for (const u of users) for (const h of u.formerly ?? []) claimed.set(h, (claimed.get(h) ?? 0) + 1);
  return users.map((u) => {
    if (!u.formerly) return u;
    const formerly = u.formerly.filter((h) => !current.has(h) && claimed.get(h) === 1);
    if (formerly.length === u.formerly.length) return u;
    const { formerly: _f, ...rest } = u;
    return formerly.length ? { ...rest, formerly } : rest;
  });
}

/** A person's handles before: valid ones, each once, never their current one. */
function normalizeFormerly(v: unknown, handle: string): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const h of v) {
    const clean = typeof h === "string" ? h.trim().toLowerCase() : "";
    if (HANDLE.test(clean) && clean !== handle && !out.includes(clean)) out.push(clean);
  }
  return out.slice(-MAX_FORMERLY);
}

/** At most this many handles before are kept per person. */
const MAX_FORMERLY = 20;

/**
 * Every former handle → the person's handle now. Threads, releases
 * and everything else in git keep the handle they were written with; they
 * read through this, so an edited handle never rewrites history.
 */
export function handleAliases(users: readonly User[], agents: readonly AgentConfig[] = []): Map<string, string> {
  const map = new Map<string, string>();
  for (const u of users) for (const h of u.formerly ?? []) map.set(h, u.handle);
  // An agent's too. One that is anyone's now, or was two's, names nobody.
  const current = new Set([...users.map((u) => u.handle), ...agents.map((a) => a.id)]);
  const claimed = new Map<string, number>();
  for (const a of agents) for (const h of a.formerly ?? []) claimed.set(h, (claimed.get(h) ?? 0) + 1);
  for (const a of agents) for (const h of a.formerly ?? []) if (!current.has(h) && !map.has(h) && claimed.get(h) === 1) map.set(h, a.id);
  return map;
}

/** The handle change, checked, on one users.json entry: the old one joins
 *  `formerly`, and a handle they had before can be taken back. */
function renamed(entry: Record<string, unknown>, from: string, to: string): Record<string, unknown> {
  if (from === to) return entry;
  const formerly = [...normalizeFormerly(entry.formerly, to), from].filter((h, i, all) => h !== to && all.indexOf(h) === i).slice(-MAX_FORMERLY);
  return { ...entry, handle: to, formerly };
}

/** Why `handle` can't be this person's, or null: valid, not an agent's,
 *  not anyone else's now or before — their old comments would read as this person. */
export function handleProblem(handle: string, ownEmail: string, raw: unknown, agentIds: Iterable<string>): string | null {
  if (!HANDLE.test(handle) || handle.length > 32) return `“${handle || "(empty)"}” can’t be a handle: use lowercase letters, numbers and hyphens, up to 32.`;
  if (new Set(agentIds).has(handle)) return `@${handle} is an agent’s handle.`;
  const list = isRecord(raw) && Array.isArray(raw.users) ? raw.users.filter(isRecord) : [];
  for (const u of list) {
    if (String(u.email ?? "").trim().toLowerCase() === ownEmail) continue;
    if (String(u.handle ?? "").trim().toLowerCase() === handle) return `@${handle} is taken.`;
    if (normalizeFormerly(u.formerly, "").includes(handle)) return `@${handle} was ${str(u.name, "someone")}’s, and their old comments still use it.`;
  }
  return null;
}

/** The kinds of notification someone turned off: known kinds, each once, in the usual order. */
export function normalizeMuted(v: unknown): NotificationKind[] {
  return Array.isArray(v) ? NOTIFICATION_KINDS.filter((k) => v.includes(k)) : [];
}

export function publicUser(u: User): PublicUser {
  return { handle: u.handle, name: u.name, role: u.role, ...(u.avatar ? { avatar: u.avatar } : {}), ...(u.formerly?.length ? { formerly: u.formerly } : {}) };
}

// -- people, from Settings ------------------------------------------------

/** A picture's file name in `avatars/`: the handle, a content hash, the type. */
export const AVATAR_FILE = /^[a-z0-9-]+-[0-9a-f]{8}\.(?:webp|png)$/;
export const MAX_USER_NAME = 60;
export const MAX_USERS = 200;

/** A change to users.json, checked. */
export type UsersResult = { ok: true; raw: Record<string, unknown> } | { ok: false; error: string };

/**
 * The Users page's list as users.json: each person's email, name, handle and
 * role, keeping what the page doesn't edit (tokensFrom, avatar) by handle. A
 * handle is never an agent's and never shared; an email never shared; a role
 * one outboard.json names; and someone can always manage Outboard.
 */
export function patchUsers(raw: unknown, list: unknown, config: OutboardConfig): UsersResult {
  if (!Array.isArray(list)) return { ok: false, error: "`users` must be a list." };
  if (list.length > MAX_USERS) return { ok: false, error: `At most ${MAX_USERS} people.` };
  const file: Record<string, unknown> = isRecord(raw) ? { ...raw } : { $schema: "outboard-users/v0.1" };
  const before = new Map((Array.isArray(file.users) ? file.users : []).filter(isRecord).map((u) => [String(u.handle ?? "").toLowerCase(), u]));
  // A handle someone had before stays theirs: only they can take it back.
  const formerOf = new Map<string, string>();
  for (const [h, u] of before) for (const f of normalizeFormerly(u.formerly, h)) formerOf.set(f, h);
  const agents = new Set(agentHandles(config.agents));
  const handles = new Set<string>();
  const emails = new Set<string>();
  const users: Record<string, unknown>[] = [];
  for (const u of list) {
    if (!isRecord(u)) return { ok: false, error: "Each person must be an object." };
    const email = str(u.email, "").trim().toLowerCase();
    const handle = str(u.handle, "").trim().toLowerCase();
    const name = str(u.name, "").trim();
    const role = str(u.role, "").trim();
    const was = typeof u.was === "string" && before.has(u.was.trim().toLowerCase()) ? u.was.trim().toLowerCase() : handle;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: `“${email || "(empty)"}” isn’t an email address.` };
    if (!HANDLE.test(handle) || handle.length > 32) return { ok: false, error: `“${handle || "(empty)"}” can’t be a handle: use lowercase letters, numbers and hyphens, up to 32.` };
    if (agents.has(handle)) return { ok: false, error: `@${handle} is an agent’s handle.` };
    if (handles.has(handle)) return { ok: false, error: `Two people can’t both be @${handle}.` };
    const owner = formerOf.get(handle);
    if (owner !== undefined && owner !== was) return { ok: false, error: `@${handle} was ${str(before.get(owner)?.name, "someone")}’s, and their old comments still use it.` };
    if (emails.has(email)) return { ok: false, error: `${email} is listed twice.` };
    if (!name) return { ok: false, error: `Give @${handle} a name.` };
    if (name.length > MAX_USER_NAME) return { ok: false, error: `A name is at most ${MAX_USER_NAME} characters.` };
    if (!Object.hasOwn(config.roles, role)) return { ok: false, error: `There is no role “${role}”.` };
    handles.add(handle);
    emails.add(email);
    const kept = before.get(was);
    users.push(kept ? { ...renamed(kept, was, handle), email, name, role } : { email, name, handle, role });
  }
  if (!users.some((u) => config.roles[u.role as string]?.manage)) return { ok: false, error: "Keep at least one person who can manage Outboard, or nobody could change these settings." };
  file.users = users;
  return { ok: true, raw: file };
}

/** One person's own change from Settings: their name and their picture's file. */
const SETTING_KEY = /^[a-z][a-zA-Z0-9-]{0,39}$/;
/** A person's theme settings as users.json may hold them: a few themes, a few short settings each. What a
 *  theme makes of them is the overlay's: a value its theme doesn't offer reads as that setting's default. */
export function normalizeThemeSettings(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!isRecord(raw)) return out;
  for (const [theme, set] of Object.entries(raw).slice(0, 24)) {
    if (!THEME_NAME.test(theme) || !isRecord(set)) continue;
    const own: Record<string, string> = {};
    for (const [k, v] of Object.entries(set).slice(0, 16)) if (SETTING_KEY.test(k) && typeof v === "string" && SETTING_KEY.test(v)) own[k] = v;
    if (Object.keys(own).length) out[theme] = own;
  }
  return out;
}

export function patchMe(raw: unknown, handle: string, change: { name?: string; avatar?: string | null; muted?: NotificationKind[]; handle?: string; theme?: string | null; themeSettings?: Record<string, Record<string, string>> }, agentIds: Iterable<string> = []): UsersResult {
  const file: Record<string, unknown> = isRecord(raw) ? { ...raw } : { $schema: "outboard-users/v0.1" };
  const list = Array.isArray(file.users) ? file.users : [];
  let found = false;
  let problem: string | null = null;
  file.users = list.map((u) => {
    if (!isRecord(u) || String(u.handle ?? "").toLowerCase() !== handle) return u;
    found = true;
    let next: Record<string, unknown> = { ...u };
    if (change.handle !== undefined && change.handle !== handle) {
      problem = handleProblem(change.handle, String(u.email ?? "").trim().toLowerCase(), raw, agentIds);
      next = renamed(next, handle, change.handle);
    }
    if (change.name !== undefined) next.name = change.name;
    if (change.avatar === null) delete next.avatar;
    else if (change.avatar !== undefined) next.avatar = change.avatar;
    if (change.muted !== undefined) {
      if (change.muted.length) next.muted = change.muted;
      else delete next.muted;
    }
    if (change.theme === null) delete next.theme;
    else if (change.theme !== undefined) next.theme = change.theme;
    if (change.themeSettings !== undefined) {
      if (Object.keys(change.themeSettings).length) next.themeSettings = change.themeSettings;
      else delete next.themeSettings;
    }
    return next;
  });
  if (problem) return { ok: false, error: problem };
  return found ? { ok: true, raw: file } : { ok: false, error: "You aren’t in users.json any more." };
}

/** outboard.json with one agent's `tokensFrom` set: every key minted for it before `at` stops working. */
export function patchAgentKeys(raw: unknown, id: string, at: string): { ok: true; raw: Record<string, unknown> } | { ok: false; error: string } {
  const file: Record<string, unknown> = isRecord(raw) ? { ...raw } : { $schema: "outboard/v0.1" };
  // An agent only the defaults name is written out, so its line has somewhere to live.
  const list = Array.isArray(file.agents) ? file.agents : normalizeConfig(file).agents.map((a) => ({ ...a }));
  let found = false;
  file.agents = list.map((a) => {
    if (!isRecord(a) || String(a.id ?? "").toLowerCase() !== id) return a;
    found = true;
    return { ...a, tokensFrom: at };
  });
  return found ? { ok: true, raw: file } : { ok: false, error: `There is no agent @${id}.` };
}

/** The most sessions one person's `sessionsEnded` lists: past it, signing out ends all of them (`tokensFrom`). */
export const MAX_ENDED_SESSIONS = 20;

/** `sessionsEnded` as stored: well-formed entries not yet expired. */
export function normalizeEnded(raw: unknown, now = Date.now()): EndedSession[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((e): e is EndedSession => isRecord(e) && typeof e.id === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(e.id) && typeof e.until === "string" && Date.parse(e.until) > now).map((e) => ({ id: e.id, until: e.until }));
}

/** One person's own passkeys: one added, or one removed by id. Or,
 *  by an admin, `tokensFrom` set — everything issued to them before is
 *  refused. Or one session ended, when they sign out of it. */
export function patchSignIn(raw: unknown, handle: string, change: { add?: Passkey; remove?: string; tokensFrom?: string; endSession?: EndedSession }): UsersResult {
  const file: Record<string, unknown> = isRecord(raw) ? { ...raw } : { $schema: "outboard-users/v0.1" };
  const list = Array.isArray(file.users) ? file.users : [];
  let found = false;
  let error: string | null = null;
  file.users = list.map((u) => {
    if (!isRecord(u) || String(u.handle ?? "").toLowerCase() !== handle) return u;
    found = true;
    const next: Record<string, unknown> = { ...u };
    let keys = normalizePasskeys(u.passkeys);
    if (change.add) {
      if (keys.some((p) => p.id === change.add!.id)) error = "That passkey is saved already.";
      else if (keys.length >= MAX_PASSKEYS) error = `Keep at most ${MAX_PASSKEYS} passkeys: remove one first.`;
      else keys = [...keys, change.add];
    }
    if (change.remove !== undefined) {
      if (!keys.some((p) => p.id === change.remove)) error = "That passkey is gone already.";
      keys = keys.filter((p) => p.id !== change.remove);
    }
    if (keys.length) next.passkeys = keys;
    else delete next.passkeys;
    if (change.tokensFrom !== undefined) next.tokensFrom = change.tokensFrom;
    if (change.endSession) {
      const ended = normalizeEnded(u.sessionsEnded).filter((e) => e.id !== change.endSession!.id);
      // Too many to list: every session before now ends instead, this one with them.
      if (ended.length >= MAX_ENDED_SESSIONS) {
        next.tokensFrom = new Date().toISOString();
        delete next.sessionsEnded;
      } else next.sessionsEnded = [...ended, change.endSession];
    }
    return next;
  });
  if (error) return { ok: false, error };
  return found ? { ok: true, raw: file } : { ok: false, error: "They aren’t in users.json any more." };
}

/** A tag as stored: lowercase words joined by hyphens, at most 32 characters. */
export function normalizeTag(tag: string): string | null {
  const t = tag
    .trim()
    .toLowerCase()
    .replace(/^#/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return t === "" ? null : t;
}

/** Pretty JSON with a trailing newline — every file Outboard writes. */
export function toJsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

export function parseJson(bytes: Uint8Array | null): unknown {
  if (bytes === null) return null;
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}
