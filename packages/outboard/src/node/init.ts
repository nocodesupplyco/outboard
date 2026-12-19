// `outboard init`: Outboard on a site that isn't ours. It writes
// the two files Outboard needs before anyone can sign in — outboard.json (the
// site, its agent, the roles) and users.json (the person running it, as
// admin) — keeps Outboard's local secret out of git, and commits the files,
// so a release made later carries them. It never overwrites: where a template
// already ships outboard.json and nobody is in users.json, it adds the person only.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { ensureGitignored } from "../server/auth.js";
import { normalizeConfig, normalizeUsers } from "../server/config.js";
import { resolveCorpusRoot } from "../server/content.js";
import { gitToplevel } from "../server/store.js";

const run = promisify(execFile);

export interface InitOptions {
  /** Who signs in first, as admin. */
  email: string;
  name?: string;
  /** The site's name; default its home page's title, else its folder's name. */
  site?: string;
  /** The folder the site's pages are in; default the working directory. */
  dir?: string;
  /** Where the site answers; default the dev address of the framework the site is on, else http://localhost:4400 (`serve`). */
  url?: string;
  /** Outboard's folder; default <repo>/outboard. */
  root?: string;
  /** Commit the files (default true). */
  commit?: boolean;
  cwd?: string;
}

export interface InitResult {
  repoRoot: string;
  /** Repo-relative. */
  files: string[];
  site: string;
  committed: boolean;
  /** True when outboard.json was already there and was kept: only the first person was added. */
  keptConfig: boolean;
  /** outboard.json's site.url: where sign-in links point. */
  url: string;
}

const git = async (cwd: string, args: string[]) => (await run("git", args, { cwd })).stdout.trim();

/** The page title before its suffix: "Hearth & Crumb · Home" → "Hearth & Crumb". */
async function titleOf(dir: string): Promise<string | null> {
  try {
    const html = await readFile(join(dir, "index.html"), "utf8");
    const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    const title = m?.[1]?.replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    return title ? title.split(/\s[·|–—-]\s/)[0]!.trim() || title : null;
  } catch {
    return null;
  }
}

/** Where the site answers on this machine: its framework's dev address, else `serve`'s.
 *  The framework is read from the nearest package.json, from the site's folder up to the repository. */
export async function localAddress(dir: string, repoRoot: string): Promise<string> {
  for (let d = dir; ; d = dirname(d)) {
    try {
      const pkg = JSON.parse(await readFile(join(d, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.astro) return "http://localhost:4321";
      if (deps.next) return "http://localhost:3000";
      break;
    } catch {
      // No package.json here (or not JSON): look one folder up.
    }
    if (d === repoRoot || dirname(d) === d) break;
  }
  return "http://localhost:4400";
}

/** What a developer's own agent needs to know about Outboard's folder, in the AGENTS.md init writes. */
export function outboardNote(dir: string): string {
  return `## Outboard

\`${dir}/\` holds Outboard's files: the comments people leave on the site
(\`threads/<scope>/<n>.json\`; \`main\` is general feedback, any other scope a
release), \`releases/\`, \`outboard.json\` and \`users.json\`. Read them directly,
but don't write them by hand: replying, resolving, tagging and publishing go
through Outboard (over MCP, Settings › Connect your AI on the site, or its
overlay), so the right person signs the commit, roles are checked, mentions
wake agents and people are notified. A change a thread asks for is an
ordinary commit on its branch: \`main\`, or \`outboard/<release>\` for a release.

To put the site online, or to fix its hosting, follow
\`node_modules/@nocodesupplyco/outboard/skills/deploy/SKILL.md\`.
`;
}

export async function initOutboard(options: InitOptions): Promise<InitResult> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const email = options.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("init needs --email you@example.com: the person who signs in first, as admin.");
  const repoRoot = await gitToplevel(cwd);
  if (!repoRoot) throw new Error("Outboard keeps everything in git. Run `git init` here first, or run this inside your site's repository.");
  const dir = resolve(cwd, options.dir ?? ".");
  if (!existsSync(dir)) throw new Error(`There is no folder ${dir}.`);
  const root = options.root ? resolve(cwd, options.root) : join(repoRoot, "outboard");
  const rootRel = relative(repoRoot, root).split("\\").join("/");
  if (rootRel === "" || rootRel.startsWith("..") || isAbsolute(rootRel)) throw new Error(`Outboard's folder ${root} must be inside the repository ${repoRoot}.`);
  const configPath = join(root, "outboard.json");
  const usersPath = join(root, "users.json");
  const readJson = async (p: string) => JSON.parse(await readFile(p, "utf8")) as unknown;
  // A template may ship Outboard's settings: then the settings are kept and init adds the first person.
  // Someone already in users.json means Outboard is set up, and nothing is written.
  const keptConfig = existsSync(configPath);
  const shipped = keptConfig ? normalizeConfig(await readJson(configPath).catch(() => { throw new Error(`${relative(repoRoot, configPath)} isn't JSON. Fix it, or remove it and run init again.`); })) : null;
  if (existsSync(usersPath)) {
    const people = shipped ? normalizeUsers(await readJson(usersPath).catch(() => null), shipped.agents) : null;
    if (!people || people.length) throw new Error(`${relative(repoRoot, usersPath)} already exists: Outboard is set up here. Edit it, or sign in.`);
  }

  const site = options.site?.trim() || shipped?.site.name || (await titleOf(dir)) || basename(dir === repoRoot ? repoRoot : dir);
  const gitName = await git(repoRoot, ["config", "user.name"]).catch(() => "");
  const local = email.split("@")[0]!;
  const name = options.name?.trim() || gitName || local.charAt(0).toUpperCase() + local.slice(1);
  // An agent's id is its handle, and a person whose handle is an agent's is dropped when users.json
  // is read. So someone named Claude takes their email's name, and a number after it if that is taken too.
  const agents = [{ id: "claude", name: "Claude", context: "", skills: [] }];
  const taken = new Set((shipped?.agents ?? agents).map((a) => a.id));
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]/g, "");
  const fromEmail = clean(local) || "me";
  let handle = clean(name.split(/\s+/)[0] ?? "") || fromEmail;
  if (taken.has(handle)) handle = fromEmail;
  for (let n = 2; taken.has(handle); n++) handle = `${fromEmail}${n}`;
  const dirRel = relative(repoRoot, dir).split("\\").join("/");
  const corpus = resolveCorpusRoot(undefined, repoRoot);
  // The site's rules for every agent go in AGENTS.md, the file Claude Code, Codex,
  // Cursor and Outboard's own agent all read; an agent's own instructions are left for its role.
  const instructions = corpus
    ? `You edit ${site}. Its words are in the Outboard corpus at ${relative(repoRoot, corpus).split("\\").join("/") || "the repository root"}; its pages are the site's own code.`
    : `You edit ${site}: ${dirRel ? `the files in ${dirRel}` : "the files in the repository"}, with no corpus. Its words live in its pages: change the HTML, CSS and JavaScript directly, reusing the site's own patterns and styles.`;

  const config = {
    $schema: "outboard/v0.1",
    site: { name: site, url: (options.url ?? (await localAddress(dir, repoRoot))).replace(/\/+$/, "") },
    agents,
    roles: { admin: { label: "Admin" }, editor: { label: "Editor" }, commenter: { label: "Commenter" } },
    tags: ["copy", "design", "bug", "seo", "a11y", "content", "layout"],
  };
  const users = { $schema: "outboard-users/v0.1", users: [{ email, name, handle, role: "admin" }] };
  await mkdir(root, { recursive: true });
  if (!keptConfig) await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`);
  await writeFile(usersPath, `${JSON.stringify(users, null, 2)}\n`);
  // Read both files back the way the server does: if the person isn't there, nobody could sign in.
  const canSignIn = normalizeUsers(await readJson(usersPath), normalizeConfig(await readJson(configPath)).agents);
  if (!canSignIn.some((u) => u.email === email && u.handle === handle)) {
    throw new Error(`${rootRel}/users.json was written, but Outboard doesn't read ${email} from it (handle “${handle}”), so nobody could sign in. Give them another handle in that file: lowercase letters, digits and dashes, and not an agent's id.`);
  }
  // A repository that already tells agents how to work keeps its own words.
  const agentsMd = !existsSync(join(repoRoot, "AGENTS.md")) && !existsSync(join(repoRoot, "CLAUDE.md"));
  if (agentsMd) await writeFile(join(repoRoot, "AGENTS.md"), `# ${site}\n\n${instructions}\n\n${outboardNote(rootRel)}`);
  const ignoreBefore = await readFile(join(repoRoot, ".gitignore"), "utf8").catch(() => null);
  await ensureGitignored(repoRoot);
  const ignoreAfter = await readFile(join(repoRoot, ".gitignore"), "utf8").catch(() => null);
  const files = [...(keptConfig ? [] : [`${rootRel}/outboard.json`]), `${rootRel}/users.json`, ...(agentsMd ? ["AGENTS.md"] : []), ...(ignoreAfter !== ignoreBefore ? [".gitignore"] : [])];

  let committed = false;
  if (options.commit !== false) {
    try {
      await git(repoRoot, ["add", "--", ...files]);
      await git(repoRoot, ["commit", "--quiet", "-m", `Outboard: set up for ${site}`, "--only", "--", ...files]);
      committed = true;
    } catch {
      // No git identity, say: the files are written; committing is the person's call.
    }
  }
  return { repoRoot, files, site, committed, keptConfig, url: shipped?.site.url || config.site.url };
}
