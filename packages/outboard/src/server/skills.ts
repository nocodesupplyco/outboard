// Skills: what agents read before they work, kept where every coding
// agent already looks for it — the repository's root instructions
// (`AGENTS.md`, or `CLAUDE.md` when that is all there is) and its skills,
// one folder each with a `SKILL.md` (the Agent Skills format: frontmatter
// with a `name` and a `description` that says when to use it, then the
// instructions). Outboard invents nothing here: Claude Code, Codex and Cursor
// read the same files over MCP, Outboard's built-in agent is handed the list
// and opens a skill when a request needs it, and Settings › Skills edits
// them as commits on the draft, like any other change.

import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import type { RepoStore, StoreChange } from "./store.js";
import type { Instructions, Skill, SkillSet } from "./types.js";

export type { Instructions, Skill, SkillSet, SkillsView } from "./types.js";

/** Where skills live: `.claude/skills` first (Claude Code), then `.agents/skills` (Codex and others). */
export const SKILL_DIRS = [".claude/skills", ".agents/skills"] as const;
/** The root instructions every agent reads first, in the order they're looked for. */
export const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** A skill's name: lowercase words joined by hyphens, as the format asks, and its folder's name. */
const SKILL_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SKILL_BYTES = 64 * 1024;
export const MAX_DESCRIPTION = 1024;
/** How much of the root instructions goes into the built-in agent's prompt. */
const MAX_INSTRUCTIONS = 24_000;

/** "Brand voice" → "brand-voice". */
export function skillId(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "");
}

/** "brand-voice" → "Brand voice": how Settings names a skill. */
export function skillTitle(id: string): string {
  const words = id.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** A SKILL.md's frontmatter and body; the frontmatter is `{}` when there is none or it doesn't parse. */
export function parseSkillFile(text: string): { front: Record<string, unknown>; body: string } {
  const m = FRONT.exec(text);
  if (!m) return { front: {}, body: text };
  let front: unknown = null;
  try {
    front = parseYaml(m[1]!);
  } catch {
    front = null;
  }
  return { front: front && typeof front === "object" && !Array.isArray(front) ? (front as Record<string, unknown>) : {}, body: text.slice(m[0].length) };
}

/** A SKILL.md with its name and description set, every other frontmatter key (license, metadata…) kept as it was. */
export function skillFile(id: string, description: string, body: string, before?: string): string {
  const kept = before ? parseSkillFile(before).front : {};
  const { name: _n, description: _d, ...rest } = kept;
  const front = stringifyYaml({ name: id, description, ...rest }, { lineWidth: 0 }).trimEnd();
  const text = body.replace(/\r\n/g, "\n").replace(/^\n+/, "").trimEnd();
  return `---\n${front}\n---\n\n${text}\n`;
}

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** Every skill on a branch and the root instructions, read through the store. */
export async function readSkills(store: RepoStore, branch: string): Promise<SkillSet> {
  const listed = await Promise.all(SKILL_DIRS.map((dir) => store.tree(branch, dir).catch(() => [] as string[])));
  const paths: string[] = [];
  const seen = new Set<string>();
  SKILL_DIRS.forEach((dir, i) => {
    for (const file of listed[i]!) {
      const rel = file.startsWith(`${dir}/`) ? file.slice(dir.length + 1) : file;
      const m = /^([^/]+)\/SKILL\.md$/.exec(rel);
      // The same skill in both places: the first one found is the one agents use.
      if (!m || seen.has(m[1]!)) continue;
      seen.add(m[1]!);
      paths.push(`${dir}/${rel}`);
    }
  });
  await store.prefetch?.(branch, [...INSTRUCTION_FILES, ...paths]).catch(() => undefined);
  const [texts, roots] = await Promise.all([Promise.all(paths.map((p) => store.read(branch, p).catch(() => null))), Promise.all(INSTRUCTION_FILES.map((p) => store.read(branch, p).catch(() => null)))]);
  const skills: Skill[] = [];
  paths.forEach((path, i) => {
    const bytes = texts[i];
    if (!bytes) return;
    const { front, body } = parseSkillFile(decode(bytes));
    const folder = path.split("/").at(-2)!;
    skills.push({ id: folder, path, description: typeof front.description === "string" ? front.description.trim() : "", body: body.replace(/^\n+/, "").trimEnd() });
  });
  skills.sort((a, b) => a.id.localeCompare(b.id));
  const at = roots.findIndex((r) => r !== null);
  const instructions: Instructions = at >= 0 ? { path: INSTRUCTION_FILES[at]!, text: decode(roots[at]!).trimEnd(), exists: true } : { path: INSTRUCTION_FILES[0], text: "", exists: false };
  return { instructions, skills };
}

/** Which of a site's skills an agent uses: those its `skills` names, or all when it names none. */
export function skillsFor(skills: readonly Skill[], picked: readonly string[]): Skill[] {
  if (picked.length === 0) return [...skills];
  const want = new Set(picked);
  const mine = skills.filter((s) => want.has(s.id));
  // Names that match no skill (labels from before skills were files) leave every skill in use.
  return mine.length > 0 ? mine : [...skills];
}

/** What the built-in agent is told: the root instructions in full, and each skill by name and when to use it. */
export function skillsPrompt(set: SkillSet, skills: readonly Skill[]): string {
  const parts: string[] = [];
  if (set.instructions.exists && set.instructions.text.trim()) {
    const text = set.instructions.text.length > MAX_INSTRUCTIONS ? `${set.instructions.text.slice(0, MAX_INSTRUCTIONS)}\n…(cut here; read_file ${set.instructions.path} for the rest)` : set.instructions.text;
    parts.push(`The site's instructions (${set.instructions.path}), for every request:\n<instructions>\n${text}\n</instructions>`);
  }
  if (skills.length > 0) {
    parts.push(
      [
        "Skills: when a request needs one, read_file its SKILL.md before you start and follow it (it may name more files beside it to read). Don't read one the request doesn't need.",
        ...skills.map((s) => `- ${s.id} (${s.path}): ${s.description || "no description"}`),
      ].join("\n"),
    );
  }
  return parts.join("\n\n");
}

/** A path only Settings changes: the root instructions and skills are an admin's. */
export function isSkillPath(path: string): boolean {
  return (INSTRUCTION_FILES as readonly string[]).includes(path) || SKILL_DIRS.some((d) => path === d || path.startsWith(`${d}/`));
}

export type SkillEdit = { ok: true; changes: StoreChange[]; message: string; id?: string } | { ok: false; status: number; error: string };

const encode = (s: string) => new TextEncoder().encode(s);

/** Change the root instructions: one file, AGENTS.md when there was none. */
export function editInstructions(set: SkillSet, text: string): SkillEdit {
  const clean = text.replace(/\r\n/g, "\n").trimEnd();
  if (encode(clean).length > MAX_SKILL_BYTES) return { ok: false, status: 413, error: "The instructions can be up to 64 KB." };
  if (!clean && !set.instructions.exists) return { ok: false, status: 400, error: "Write the instructions first." };
  return { ok: true, changes: [{ path: set.instructions.path, content: encode(clean ? `${clean}\n` : "") }], message: `Skills: change the site instructions (${set.instructions.path})` };
}

/** Add a skill (no `id`) or change one: one SKILL.md, the folder named for it. */
export function editSkill(set: SkillSet, id: string | null, input: { name?: unknown; description?: unknown; body?: unknown }, before: string | null): SkillEdit {
  const description = typeof input.description === "string" ? input.description.replace(/\s+/g, " ").trim() : "";
  const body = typeof input.body === "string" ? input.body : "";
  if (!description) return { ok: false, status: 400, error: "Say when to use it: agents decide from that line whether to read the skill." };
  if (description.length > MAX_DESCRIPTION) return { ok: false, status: 400, error: `“When to use” can be up to ${MAX_DESCRIPTION} characters.` };
  if (!body.trim()) return { ok: false, status: 400, error: "Write the skill’s instructions." };
  if (id === null) {
    const name = typeof input.name === "string" ? input.name : "";
    const next = skillId(name);
    if (!next) return { ok: false, status: 400, error: "Give the skill a name." };
    if (set.skills.some((s) => s.id === next)) return { ok: false, status: 409, error: `There’s already a skill called “${skillTitle(next)}”.` };
    const path = `${SKILL_DIRS[0]}/${next}/SKILL.md`;
    const text = skillFile(next, description, body);
    if (encode(text).length > MAX_SKILL_BYTES) return { ok: false, status: 413, error: "A skill can be up to 64 KB." };
    return { ok: true, id: next, changes: [{ path, content: encode(text) }], message: `Skills: add ${skillTitle(next)}` };
  }
  const skill = set.skills.find((s) => s.id === id);
  if (!skill || !SKILL_ID.test(id)) return { ok: false, status: 404, error: "There’s no such skill any more." };
  const text = skillFile(id, description, body, before ?? undefined);
  if (encode(text).length > MAX_SKILL_BYTES) return { ok: false, status: 413, error: "A skill can be up to 64 KB." };
  return { ok: true, id, changes: [{ path: skill.path, content: encode(text) }], message: `Skills: change ${skillTitle(id)}` };
}

/** Delete a skill: its SKILL.md and `files`, repo-relative — every file in its folder, in each place skills live. */
export function deleteSkill(set: SkillSet, id: string, files: readonly string[]): SkillEdit {
  const skill = set.skills.find((s) => s.id === id);
  if (!skill) return { ok: false, status: 404, error: "There’s no such skill any more." };
  const all = new Set([skill.path, ...files.filter((f) => SKILL_DIRS.some((d) => f.startsWith(`${d}/${id}/`)))]);
  return { ok: true, changes: [...all].map((path) => ({ path, content: null })), message: `Skills: delete ${skillTitle(id)}` };
}
