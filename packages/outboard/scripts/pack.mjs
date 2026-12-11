// Stage @nocodesupplyco/outboard as npm would install it, alone.
//
// In this repository Outboard imports its sibling packages by name
// (`@nocodesupplyco/outboard-data`, `@nocodesupplyco/outboard-models`, `@nocodesupplyco/outboard-validator`, and theirs). None of
// them is published, so the package as built here can't be installed
// anywhere else. This script makes the installable one in `.pack/`:
//
//   1. copies dist/, bin/, assets/ and the README and notices;
//   2. copies each internal package's built files to dist/vendor/<name>/;
//   3. rewrites every import of an internal package, in .js and .d.ts, to
//      the relative path of its vendored file;
//   4. writes a package.json whose dependencies are the third-party ones
//      Outboard and the vendored packages really need, and whose peers
//      include the vendored packages' own (the writer's SDK, optional);
//   5. runs `npm pack` there, unless --no-tarball.
//
// The repository's own dist/ is untouched: here the workspace still shares
// one copy of each package.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const stage = join(root, ".pack");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const fail = (message) => {
  console.error(`pack: ${message}`);
  process.exit(1);
};

const manifest = readJson(join(root, "package.json"));
if (!existsSync(join(root, "dist/server/index.js"))) fail("dist/ is missing: build @nocodesupplyco/outboard first.");

// ------------------------------------------------- the internal packages
/** name → { dir, manifest, short }, for everything reached through `workspace:` dependencies. */
const internal = new Map();
function collect(fromDir, deps) {
  for (const [name, range] of Object.entries(deps ?? {})) {
    if (!String(range).startsWith("workspace:") || internal.has(name)) continue;
    const dir = realpathSync(join(fromDir, "node_modules", ...name.split("/")));
    const pkg = readJson(join(dir, "package.json"));
    if (!existsSync(join(dir, "dist"))) fail(`${name} is not built.`);
    internal.set(name, { dir, manifest: pkg, short: name.split("/").pop() });
    collect(dir, pkg.dependencies);
  }
}
collect(root, manifest.dependencies);

// ------------------------------------------------------------ the files
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
/** Source maps point at src/, which isn't shipped: they stay behind. */
const shipped = (source) => !/\.map$|\.tsbuildinfo$/.test(source);
for (const entry of manifest.files) {
  const from = join(root, entry);
  if (!existsSync(from)) fail(`${entry} is listed in "files" but missing.`);
  cpSync(from, join(stage, entry), { recursive: true, filter: shipped });
}
for (const name of ["README.md", "LICENSE"]) cpSync(join(root, name), join(stage, name));
for (const { dir, short } of internal.values()) cpSync(join(dir, "dist"), join(stage, "dist/vendor", short), { recursive: true, filter: shipped });

// ---------------------------------------------------------- the imports
/** Where an internal specifier (`@nocodesupplyco/outboard-data/document`) lands in the stage, as code and as types. */
function target(specifier) {
  const name = [...internal.keys()].find((n) => specifier === n || specifier.startsWith(`${n}/`));
  if (!name) return null;
  const { manifest: pkg, short } = internal.get(name);
  const key = specifier === name ? "." : `.${specifier.slice(name.length)}`;
  const entry = pkg.exports?.[key] ?? (key === "." && pkg.main ? { import: pkg.main, types: pkg.types } : null);
  if (!entry) fail(`${name} has no export "${key}" (asked for as ${specifier}).`);
  const code = typeof entry === "string" ? entry : entry.import ?? entry.default;
  const types = typeof entry === "string" ? entry.replace(/\.js$/, ".d.ts") : entry.types ?? code.replace(/\.js$/, ".d.ts");
  const place = (p) => {
    if (!p.startsWith("./dist/")) fail(`${name}'s export "${key}" is outside dist/: ${p}`);
    return join(stage, "dist/vendor", short, p.slice("./dist/".length));
  };
  return { code: place(code), types: place(types) };
}

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(@nocodesupplyco\/outboard-[^"']+)\2/g;
let rewritten = 0;
for (const file of walk(join(stage, "dist"))) {
  const isTypes = file.endsWith(".d.ts");
  if (!isTypes && !file.endsWith(".js")) continue;
  const before = readFileSync(file, "utf8");
  const after = before
    .replace(IMPORT, (whole, lead, quote, specifier) => {
      const to = target(specifier);
      if (!to) return whole;
      const dest = isTypes ? to.types : to.code;
      if (!existsSync(dest)) fail(`${specifier} resolves to ${relative(stage, dest)}, which doesn't exist.`);
      let rel = relative(dirname(file), isTypes ? dest.replace(/\.d\.ts$/, ".js") : dest).split(sep).join("/");
      if (!rel.startsWith(".")) rel = `./${rel}`;
      rewritten += 1;
      return `${lead}${quote}${rel}${quote}`;
    })
    .replace(/\n\/\/# sourceMappingURL=.*$/gm, "");
  if (after !== before) writeFileSync(file, after);
}

// Nothing internal may be left for Node or TypeScript to resolve.
for (const file of walk(join(stage, "dist"))) {
  if (!file.endsWith(".js") && !file.endsWith(".d.ts")) continue;
  for (const m of readFileSync(file, "utf8").matchAll(IMPORT)) {
    if (target(m[3])) fail(`${relative(stage, file)} still imports ${m[3]}.`);
  }
}

// --------------------------------------------------------- the manifest
const dependencies = {};
const need = (name, range, by) => {
  if (String(range).startsWith("workspace:")) return;
  if (dependencies[name] && dependencies[name] !== range) fail(`${name} is wanted as ${dependencies[name]} and as ${range} (by ${by}): make them one range.`);
  dependencies[name] = range;
};
for (const [name, range] of Object.entries(manifest.dependencies ?? {})) need(name, range, manifest.name);
for (const [name, { manifest: pkg }] of internal) for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) need(dep, range, name);

// A vendored package's peers become the staged package's: what it asks the
// site to install, such as the writer's SDK, which only a site that uses the
// built-in agent needs. A peer is never also a dependency.
const peerDependencies = { ...(manifest.peerDependencies ?? {}) };
const peerDependenciesMeta = { ...(manifest.peerDependenciesMeta ?? {}) };
for (const [name, { manifest: pkg }] of internal) {
  for (const [peer, range] of Object.entries(pkg.peerDependencies ?? {})) {
    // Outboard's own range for a peer stands; a second vendored package must agree with the first.
    if (manifest.peerDependencies?.[peer]) continue;
    if (peerDependencies[peer] && peerDependencies[peer] !== range) fail(`${peer} is a peer as ${peerDependencies[peer]} and as ${range} (by ${name}): make them one range.`);
    peerDependencies[peer] = range;
    if (pkg.peerDependenciesMeta?.[peer]) peerDependenciesMeta[peer] = pkg.peerDependenciesMeta[peer];
  }
}
for (const peer of Object.keys(peerDependencies)) if (dependencies[peer]) fail(`${peer} is both a dependency and a peer: it must be one.`);

const { devDependencies: _dev, scripts: _scripts, dependencies: _deps, ...kept } = manifest;
const out = { ...kept, dependencies: Object.fromEntries(Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b))), peerDependencies, peerDependenciesMeta };
writeFileSync(join(stage, "package.json"), `${JSON.stringify(out, null, 2)}\n`);

const bytes = walk(stage).reduce((sum, f) => sum + statSync(f).size, 0);
console.log(`pack: staged ${relative(process.cwd(), stage) || "."} — ${internal.size} internal packages vendored (${[...internal.keys()].join(", ")}), ${rewritten} imports rewritten, ${(bytes / 1024 / 1024).toFixed(1)} MB`);
console.log(`pack: dependencies ${Object.entries(out.dependencies).map(([n, r]) => `${n}@${r}`).join(", ")}`);
console.log(`pack: peers ${Object.entries(out.peerDependencies).map(([n, r]) => `${n}@${r}${out.peerDependenciesMeta[n]?.optional ? " (optional)" : ""}`).join(", ")}`);

if (!process.argv.includes("--no-tarball")) {
  // `private` would stop a publish, not a pack; npm pack ignores it.
  const made = execFileSync("npm", ["pack", "--silent"], { cwd: stage, encoding: "utf8" }).trim().split("\n").pop();
  console.log(`pack: ${join(relative(process.cwd(), stage), made)}`);
}
