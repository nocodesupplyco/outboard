// What `npm create outboard` knows about a site: which kind it is, which
// package manager it uses, and the lines Outboard needs in the site's own
// files. Every edit here is to a string, and gives null when the file isn't
// in a shape it can change safely, so the command says what to add by hand
// instead of guessing.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const PACKAGE = "@nocodesupplyco/outboard";

export type SiteKind = "astro" | "next" | "html" | "other";
export type Manager = "npm" | "pnpm" | "yarn" | "bun";

export interface Site {
  kind: SiteKind;
  manager: Manager;
  /** The site has a package.json, so Outboard is installed into it. */
  hasPackage: boolean;
  /** Outboard is already among its dependencies. */
  installed: boolean;
  /** Why a framework's own binding isn't used: its version is too old. */
  note?: string;
}

const read = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const LOCKS: [string, Manager][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
];

/** The nearest lockfile's manager, else the one that ran this command, else npm. */
export function managerOf(dir: string, userAgent = process.env.npm_config_user_agent ?? ""): Manager {
  for (let at = dir; ; at = dirname(at)) {
    for (const [file, manager] of LOCKS) if (existsSync(join(at, file))) return manager;
    if (dirname(at) === at) break;
  }
  const ran = /^(pnpm|yarn|bun|npm)\//.exec(userAgent)?.[1];
  return (ran as Manager | undefined) ?? "npm";
}

/** A dependency's major version: the installed one, else the first number of its range. */
function majorOf(dir: string, name: string, range: string): number | null {
  let version = range;
  // The copy in the site's own node_modules, never one found elsewhere on the machine.
  const installed = read(join(dir, "node_modules", name, "package.json"));
  if (installed !== null) version = (JSON.parse(installed) as { version?: string }).version ?? range;
  const major = /\d+/.exec(version)?.[0];
  return major === undefined ? null : Number(major);
}

/** Outboard's bindings start at these versions. */
const SINCE = { astro: 7, next: 16 } as const;
const LABEL = { astro: "Astro", next: "Next.js" } as const;

export function detect(dir: string, userAgent?: string): Site {
  const manager = managerOf(dir, userAgent);
  const source = read(join(dir, "package.json"));
  if (source === null) return { kind: "html", manager, hasPackage: false, installed: false };
  const manifest = JSON.parse(source) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts?: Record<string, string> };
  const deps = { ...manifest.devDependencies, ...manifest.dependencies };
  const base = { manager, hasPackage: true, installed: PACKAGE in deps };
  for (const kind of ["astro", "next"] as const) {
    const range = deps[kind];
    if (range === undefined) continue;
    const major = majorOf(dir, kind, range);
    if (major !== null && major < SINCE[kind]) {
      return { ...base, kind: "other", note: `Outboard's ${LABEL[kind]} binding needs ${LABEL[kind]} ${SINCE[kind]} or later, and this site has ${major}. It can still run in front of the site.` };
    }
    return { ...base, kind };
  }
  // A site with its own dev server is put behind `serve --proxy`; a folder of pages is served as it is.
  return { ...base, kind: manifest.scripts?.dev || manifest.scripts?.start ? "other" : "html" };
}

/** The command that adds Outboard to the site's dependencies. */
export function installCommand(manager: Manager): [string, string[]] {
  return [manager, [manager === "npm" ? "install" : "add", PACKAGE]];
}

// --------------------------------------------------------- edits to strings

/** `source` with an import line after its last import (or first, when it has none). */
function withImport(source: string, line: string): string {
  const imports = [...source.matchAll(/^import\b[^;]*?(?:from\s*)?["'][^"']+["'];?[ \t]*$/gm)];
  const last = imports[imports.length - 1];
  if (!last) return `${line}\n${source}`;
  const end = last.index + last[0].length;
  return `${source.slice(0, end)}\n${line}${source.slice(end)}`;
}

/** astro.config with Outboard's integration, the same text when it is there already, or null. */
export function astroConfig(source: string): string | null {
  if (source.includes(`${PACKAGE}/astro`)) return source;
  let out: string;
  const list = /integrations\s*:\s*\[/.exec(source);
  const config = /defineConfig\(\s*\{/.exec(source);
  if (list) {
    const at = list.index + list[0].length;
    const rest = source.slice(at);
    const nextLine = /^[ \t]*\r?\n([ \t]*)/.exec(rest);
    if (/^\s*\]/.test(rest)) out = `${source.slice(0, at)}outboard()${rest.replace(/^\s*/, "")}`;
    else if (nextLine) out = `${source.slice(0, at)}\n${nextLine[1]}outboard(),${rest}`;
    else out = `${source.slice(0, at)}outboard(), ${rest}`;
  } else if (config) {
    const at = config.index + config[0].length;
    const rest = source.slice(at);
    out = `${source.slice(0, at)}\n  integrations: [outboard()],${/^\s*\}/.test(rest) ? `\n${rest.replace(/^\s*/, "")}` : rest}`;
  } else return null;
  return withImport(out, `import outboard from "${PACKAGE}/astro";`);
}

/** next.config with its default export wrapped in withOutboard, the same text when it is already, or null. */
export function nextConfig(source: string): string | null {
  if (source.includes(`${PACKAGE}/next`)) return source;
  // An identifier or one call on one line: `export default nextConfig;`, `export default withMDX(nextConfig);`.
  const exports = [...source.matchAll(/^export default\s+([A-Za-z_$][\w$.]*(?:\(.*\))?)[ \t]*;?[ \t]*$/gm)];
  const found = exports[0];
  if (exports.length !== 1 || !found || found[1] === "function" || found[1] === "async") return null;
  const out = `${source.slice(0, found.index)}export default withOutboard(${found[1]});${source.slice(found.index + found[0].length)}`;
  return withImport(out, `import { withOutboard } from "${PACKAGE}/next";`);
}

const LOADER = `<script src="/outboard/loader.js" defer />`;

/** The root layout with the loader's tag before </body>, the same text when it is there, or null. */
export function nextLayout(source: string): string | null {
  if (source.includes("/outboard/loader.js")) return source;
  const body = /^([ \t]*)<\/body>/m.exec(source);
  if (body) return `${source.slice(0, body.index)}${body[1]}  ${LOADER}\n${source.slice(body.index)}`;
  const inline = source.lastIndexOf("</body>");
  return inline === -1 ? null : `${source.slice(0, inline)}${LOADER}${source.slice(inline)}`;
}

// ------------------------------------------------------------- the binding

export interface Bound {
  /** Files written or changed, relative to the site's folder. */
  changed: string[];
  /** What is left to add by hand, in words. */
  todo: string[];
}

const first = (dir: string, names: string[]): string | null => names.find((name) => existsSync(join(dir, name))) ?? null;

function edit(dir: string, file: string, change: (source: string) => string | null, bound: Bound, byHand: string): void {
  const source = readFileSync(join(dir, file), "utf8");
  const out = change(source);
  if (out === null) bound.todo.push(byHand);
  else if (out !== source) {
    writeFileSync(join(dir, file), out);
    bound.changed.push(file);
  }
}

function create(dir: string, file: string, content: string, bound: Bound): void {
  if (existsSync(join(dir, file))) return;
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), content);
  bound.changed.push(file);
}

function bindAstro(dir: string, bound: Bound): void {
  const byHand = `Add Outboard to your Astro config: import outboard from "${PACKAGE}/astro" and put outboard() in integrations.`;
  const file = first(dir, ["astro.config.mjs", "astro.config.ts", "astro.config.js", "astro.config.mts"]);
  if (file) edit(dir, file, astroConfig, bound, byHand);
  else create(dir, "astro.config.mjs", `import { defineConfig } from "astro/config";\nimport outboard from "${PACKAGE}/astro";\n\nexport default defineConfig({\n  integrations: [outboard()],\n});\n`, bound);
}

function bindNext(dir: string, bound: Bound): void {
  const app = first(dir, ["app", "src/app"]);
  if (!app) {
    bound.todo.push("Outboard's Next.js binding needs the app router, and this site has no app folder. See “Try it” in the package README for the files to add.");
    return;
  }
  const ts = existsSync(join(dir, "tsconfig.json"));
  const ext = ts ? "ts" : "js";
  create(dir, `${app}/outboard/[[...path]]/route.${ext}`, `import { outboard } from "${PACKAGE}/next";\n\nexport const { GET, HEAD, POST, PUT, PATCH, DELETE } = outboard();\n`, bound);

  // proxy.ts sits beside the app folder. A site with its own (or the older middleware) keeps it.
  const beside = app === "app" ? "" : "src/";
  const own = first(dir, ["proxy.ts", "proxy.js", "middleware.ts", "middleware.js"].map((name) => `${beside}${name}`));
  if (own) {
    if (!(read(join(dir, own)) ?? "").includes(`${PACKAGE}/next/gate`)) bound.todo.push(`${own} is your own: to keep a release's preview to your team, call outboardGate() from "${PACKAGE}/next/gate" in it.`);
  } else create(dir, `${beside}proxy.${ext}`, `// Keeps a release's preview to your team. On the live site and in next dev it lets everything through.\nexport { proxy } from "${PACKAGE}/next/gate";\n`, bound);

  const configByHand = `Wrap your Next config: import { withOutboard } from "${PACKAGE}/next" and export default withOutboard(yourConfig).`;
  const config = first(dir, ["next.config.mjs", "next.config.ts", "next.config.js", "next.config.mts"]);
  if (config) edit(dir, config, nextConfig, bound, configByHand);
  else create(dir, "next.config.mjs", `import { withOutboard } from "${PACKAGE}/next";\n\nexport default withOutboard({});\n`, bound);

  const layoutByHand = `Add ${LOADER} inside <body> in your root layout.`;
  const layout = first(dir, ["layout.tsx", "layout.jsx", "layout.js"].map((name) => `${app}/${name}`));
  if (layout) edit(dir, layout, nextLayout, bound, layoutByHand);
  else bound.todo.push(layoutByHand);
}

/** Adds Outboard to the site's own files. A plain HTML site, or one behind the proxy, needs nothing. */
export function bind(dir: string, kind: SiteKind): Bound {
  const bound: Bound = { changed: [], todo: [] };
  if (kind === "astro") bindAstro(dir, bound);
  if (kind === "next") bindNext(dir, bound);
  return bound;
}

/** Where the site answers on this machine once it is started. */
export const ADDRESS: Record<SiteKind, string> = {
  astro: "http://localhost:4321",
  next: "http://localhost:3000",
  html: "http://localhost:4400",
  other: "http://localhost:4400",
};
