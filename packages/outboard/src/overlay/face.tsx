// A face: a person's picture when they set one in Settings, else
// their initials on their colour; an agent's picture, or the being picked
// for it — the robot unless one was — on its colour. One component
// for the thread, the mention list, presence, Settings and the Users page.

import { AGENT_ICONS, type AgentIcon } from "../server/types.js";
import { apiBase } from "./actions.js";
import { initials, peer } from "./format.js";
import { useApp } from "./store.js";
import { icon } from "./ui/icons.js";

export function avatarUrl(file: string): string {
  return `${apiBase()}/api/avatars/${file}`;
}

const GLYPHS = Object.fromEntries(AGENT_ICONS.map((n) => [n, icon(n)])) as Record<AgentIcon, ReturnType<typeof icon>>;
const isGlyph = (v: string): v is AgentIcon => (AGENT_ICONS as readonly string[]).includes(v);

/** One of the beings an agent's face can be; the robot for anything else. */
export function AgentGlyph({ name, size }: { name: string; size: number }) {
  const G = GLYPHS[isGlyph(name) ? name : "bot"];
  return <G size={size} />;
}

export function Face({ handle, name, agent = false, small = false, className = "", picture }: { handle: string; name: string; agent?: boolean; small?: boolean; className?: string; picture?: string | null }) {
  const stored = useApp((s) => (agent ? s.session?.agents.find((a) => a.id === handle)?.avatar : s.session?.users.find((u) => u.handle === handle)?.avatar));
  const file = picture === undefined ? stored : picture;
  const c = peer(handle, agent);
  const cls = `avatar${small ? " avatar--sm" : ""}${className ? ` ${className}` : ""}`;
  if (file && !isGlyph(file)) return <img className={`${cls} avatar--pic`} src={file.startsWith("data:") ? file : avatarUrl(file)} alt="" aria-hidden="true" draggable={false} />;
  return (
    <span className={cls} style={{ background: c.bg, color: c.ink }} aria-hidden="true">
      {agent ? <AgentGlyph name={file ?? "bot"} size={small ? 11 : 14} /> : name === "?" ? "?" : initials(name)}
    </span>
  );
}

const TaskGlyph = icon("list-todo");

/** A task's post: its own face, a checklist on a quiet disc, so a
 *  message a task sent on its own reads apart from its owner's. */
export function TaskFace({ small = false }: { small?: boolean }) {
  return (
    <span className={`avatar avatar--task${small ? " avatar--sm" : ""}`} aria-hidden="true">
      <TaskGlyph size={small ? 11 : 14} />
    </span>
  );
}

/** The task a comment carries: its own mark, or the thread's when it is the run's first word. */
export function taskOf(thread: { task?: { id: string; name: string } | undefined; comments: readonly { id: string }[] }, comment: { id: string; task?: { id: string; name: string } | undefined }): { id: string; name: string } | undefined {
  return comment.task ?? (thread.comments[0]?.id === comment.id ? thread.task : undefined);
}
