// Eject: a site takes one of Outboard's own panels into its repository
// to change it as it likes. `outboard eject content` copies Outboard's
// source for that piece into `outboard/mods/ejected/content/`, its imports
// of Outboard's other modules pointed at `@nocodesupplyco/outboard/mods/internal/…` (the
// overlay's own instances, unstable between versions), with a small index
// that registers it in place of Outboard's, and imports that from the
// folder's `index.tsx`. The copy as shipped stays beside it in `.upstream/`,
// so `outboard doctor` can show what changed in Outboard since, and with
// `--merge` fold those changes into the site's copy (git merge-file).
//
// Everything lands in outboard/mods/, which only the repository changes:
// nothing Outboard commits may touch it.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

export interface Piece {
  /** Outboard's file, by its path under src/. */
  file: string;
  /** The panel it draws. */
  panel: string;
  /** What the piece's index registers: `{ ...panelById(panel)!, <this> }`. */
  register: string;
  /** The index's own imports, beside the copy's. */
  imports: string[];
  /** What the index imports from the copy. */
  uses: string[];
}

const I = "@nocodesupplyco/outboard/mods/internal";

export const PIECES: Record<string, Piece> = {
  content: {
    file: "overlay/content.tsx",
    panel: "content",
    imports: [`import { setSidebar } from "${I}/overlay/actions";`, `import { EntryEditor } from "${I}/overlay/lazy";`],
    uses: ["ContentHead", "ContentTools", "Navigator"],
    register: `useTitle: (name: string) => <ContentHead name={name} onClose={() => setSidebar(false)} />,
  Tools: ContentTools,
  Body: ({ view }: { view: { kind: string; id?: string } }) => (view.kind === "entry" ? <EntryEditor key={view.id} id={view.id!} /> : <Navigator />),`,
  },
  inbox: {
    file: "overlay/inbox.tsx",
    panel: "inbox",
    imports: [],
    uses: ["AlertView", "NotificationsView"],
    register: `Body: ({ view }: { view: { kind: string; id?: string } }) => (view.kind === "alert" ? <AlertView id={view.id!} /> : <NotificationsView />),`,
  },
  settings: {
    file: "overlay/settings.tsx",
    panel: "settings",
    imports: [],
    uses: ["SettingsView"],
    register: `Body: ({ layout, splitPossible }: { layout: any; splitPossible: boolean }) => <SettingsView layout={layout} splitPossible={splitPossible} />,`,
  },
  thread: {
    file: "overlay/thread.tsx",
    panel: "chat",
    imports: [`import { useApp } from "${I}/overlay/store";`, `import { ListView } from "${I}/overlay/sidebar";`],
    uses: ["ThreadView"],
    register: `Body: function ChatBody({ view, layout }: { view: { kind: string; id?: string; from?: unknown }; layout: any }) {
    const thread = useApp((s: any) =>
      view.kind !== "thread" ? undefined : s.threads.find((t: any) => t.id === view.id) ?? (view.from ? s.mainThreads.find((t: any) => t.id === view.id) : undefined),
    );
    return thread ? <ThreadView thread={thread} /> : <ListView layout={layout} />;
  },`,
  },
};

const here = dirname(fileURLToPath(import.meta.url));

/** This install's version of Outboard. */
export function outboardVersion(): string {
  return (JSON.parse(readFileSync(join(here, "../../package.json"), "utf8")) as { version: string }).version;
}

/** Outboard's source for a file under src/: shipped in dist/eject/ (built), or the workspace's src/ (tests). */
function upstreamSource(file: string): string {
  for (const p of [join(here, "../eject", file), join(here, "..", file)]) if (existsSync(p)) return readFileSync(p, "utf8");
  throw new Error(`${file} isn't in this install of Outboard.`);
}

/** What this install's @nocodesupplyco/outboard/mods/internal offers: each module, by its path under src/, and its names. */
export function internalModules(): Map<string, Set<string>> {
  const json = join(here, "../eject/internal.json");
  if (existsSync(json)) return new Map(Object.entries(JSON.parse(readFileSync(json, "utf8")) as Record<string, string[]>).map(([k, v]) => [k, new Set(v)]));
  const ts = join(here, "../overlay/internal.ts");
  if (!existsSync(ts)) return new Map();
  const text = readFileSync(ts, "utf8");
  return new Map([...text.matchAll(/^ {2}"([^"]+)": \{ ([^}]*) \},$/gm)].map((m) => [m[1]!, new Set(m[2]!.split(",").map((p) => p.split(":")[0]!.trim()))]));
}

const SPEC = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']+)\2/g;

/** A file of Outboard's with its relative imports pointed at `@nocodesupplyco/outboard/mods/internal/<path under src>`. */
export function rewriteImports(file: string, text: string): string {
  const dir = posix.dirname(file);
  return text.replace(SPEC, (_all, lead: string, q: string, spec: string) => {
    const key = posix.normalize(posix.join(dir, spec)).replace(/\.(js|jsx|ts|tsx)$/, "");
    return `${lead}${q}${I}/${key}${q}`;
  });
}

/** What a file imports from @nocodesupplyco/outboard/mods/internal: each module and the names it takes (none for a type-only import). */
export function internalImports(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of text.matchAll(/\bimport\s+(type\s+)?(?:\{([^}]*)\}\s*from\s*)?["']@nocodesupplyco\/outboard\/mods\/internal\/([^"']+)["']/g)) {
    const set = out.get(m[3]!) ?? new Set<string>();
    if (!m[1])
      for (const part of (m[2] ?? "").split(",")) {
        const name = part.trim();
        if (name && !name.startsWith("type ")) set.add(name.split(/\s+as\s+/)[0]!.trim());
      }
    out.set(m[3]!, set);
  }
  return out;
}

/** What a file imports from internal that this install doesn't offer: `module` or `module › name`. */
export function missingInternals(text: string, known = internalModules()): string[] {
  const missing: string[] = [];
  for (const [mod, names] of internalImports(text)) {
    const has = known.get(mod);
    if (!has) {
      if (names.size) missing.push(mod);
      continue;
    }
    for (const n of names) if (!has.has(n)) missing.push(`${mod} › ${n}`);
  }
  return missing;
}

function pieceIndex(name: string, piece: Piece, version: string): string {
  const local = posix.basename(piece.file).replace(/\.tsx?$/, "");
  return `// Outboard's ${piece.panel} panel, ejected from @nocodesupplyco/outboard ${version}: ./${local}.tsx
// is the site's own now. Its imports of Outboard's other modules go through
// @nocodesupplyco/outboard/mods/internal, which changes between versions: after updating
// Outboard, \`npx @nocodesupplyco/outboard doctor\` shows what changed in this piece upstream.

import { panelById, registerPanel } from "${I}/overlay/panel-registry";
${piece.imports.join("\n")}${piece.imports.length ? "\n" : ""}import { ${piece.uses.join(", ")} } from "./${local}";

registerPanel({
  ...panelById(${JSON.stringify(piece.panel)})!,
  ${piece.register}
});
`;
}

interface Source {
  piece: string;
  file: string;
  outboard: string;
}

export interface EjectResult {
  files: string[];
}

/** Copy a piece into `<outboardDir>/mods/ejected/<piece>/` and import it from the folder's index. */
export function eject(outboardDir: string, name: string, opts: { force?: boolean } = {}): EjectResult {
  const piece = PIECES[name];
  if (!piece) throw new Error(`No piece called ${name}: one of ${Object.keys(PIECES).join(", ")}.`);
  const ui = join(outboardDir, "mods");
  const dir = join(ui, "ejected", name);
  if (existsSync(dir) && !opts.force) throw new Error(`${name} is already ejected (outboard/mods/ejected/${name}/). Pass --force to copy it again over your changes.`);
  const version = outboardVersion();
  const copy = rewriteImports(piece.file, upstreamSource(piece.file));
  const base = posix.basename(piece.file);
  mkdirSync(join(dir, ".upstream"), { recursive: true });
  const files: Record<string, string> = {
    [join(dir, base)]: copy,
    [join(dir, ".upstream", base)]: copy,
    [join(dir, ".upstream", "source.json")]: `${JSON.stringify({ piece: name, file: piece.file, outboard: version } satisfies Source, null, 2)}\n`,
    [join(dir, "index.tsx")]: pieceIndex(name, piece, version),
  };
  for (const [p, text] of Object.entries(files)) writeFileSync(p, text);
  // The folder's index imports it: the one it has, or a new one.
  const entry = ["index.tsx", "index.ts", "index.jsx", "index.js"].map((n) => join(ui, n)).find((p) => existsSync(p)) ?? join(ui, "index.tsx");
  const line = `import "./ejected/${name}";`;
  const had = existsSync(entry) ? readFileSync(entry, "utf8") : "";
  if (!had.includes(line)) {
    const header = had ? "" : "// The site's own code for Outboard's overlay: tabs it adds, and pieces it has ejected.\n\n";
    writeFileSync(entry, `${header}${line}\n${had}`);
  }
  return { files: [...Object.keys(files).filter((p) => !p.includes(".upstream")), entry] };
}

export interface DoctorReport {
  piece: string;
  from: string;
  /** Outboard's copy changed since the piece was ejected (or last merged). */
  changed: boolean;
  /** `git diff` of Outboard's copy then and now. */
  diff: string;
  /** What the site's copy imports from internal that this version doesn't offer (`module` or `module › name`). */
  missing: string[];
  /** With merge: the conflicts git merge-file left in the site's copy. */
  conflicts?: number;
}

function diffOf(a: string, b: string): string {
  try {
    execFileSync("git", ["diff", "--no-index", "--no-color", "--", a, b], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return "";
  } catch (e) {
    // Exit code 1: the files differ, and stdout is the diff.
    return String((e as { stdout?: string }).stdout ?? "");
  }
}

/** Each ejected piece against this version of Outboard; with `merge`, its upstream changes folded into the site's copy. */
export function doctor(outboardDir: string, opts: { merge?: boolean } = {}): DoctorReport[] {
  const root = join(outboardDir, "mods", "ejected");
  if (!existsSync(root)) return [];
  const known = internalModules();
  const version = outboardVersion();
  const reports: DoctorReport[] = [];
  for (const name of readdirSync(root).sort()) {
    const meta = join(root, name, ".upstream", "source.json");
    if (!existsSync(meta)) continue;
    const source = JSON.parse(readFileSync(meta, "utf8")) as Source;
    const base = posix.basename(source.file);
    const mine = join(root, name, base);
    const then = join(root, name, ".upstream", base);
    const now = rewriteImports(source.file, upstreamSource(source.file));
    const changed = readFileSync(then, "utf8") !== now;
    const fresh = join(root, name, ".upstream", `${base}.new`);
    let diff = "";
    let conflicts: number | undefined;
    if (changed) {
      writeFileSync(fresh, now);
      diff = diffOf(then, fresh);
      if (opts.merge) {
        try {
          execFileSync("git", ["merge-file", "-L", "yours", "-L", `outboard ${source.outboard}`, "-L", `outboard ${version}`, mine, then, fresh], { stdio: "ignore" });
          conflicts = 0;
        } catch (e) {
          conflicts = (e as { status?: number }).status ?? 1;
        }
        writeFileSync(then, now);
        writeFileSync(meta, `${JSON.stringify({ ...source, outboard: version }, null, 2)}\n`);
      }
      rmSync(fresh);
    }
    const missing = [mine, join(root, name, "index.tsx")].flatMap((f) => (existsSync(f) ? missingInternals(readFileSync(f, "utf8"), known) : []));
    reports.push({ piece: name, from: source.outboard, changed, diff, missing, ...(conflicts !== undefined ? { conflicts } : {}) });
  }
  return reports;
}
