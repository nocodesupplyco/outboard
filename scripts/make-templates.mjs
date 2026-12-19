// The deploy-button templates, made from the starters: `templates/` holds
// sites that stand on their own (Outboard from npm, no workspace), because a
// host's deploy button copies one folder into someone's new repository.
//
//   pnpm build && node scripts/make-templates.mjs          write them
//   node scripts/make-templates.mjs --check                 fail when they are out of date
//
// One source: a starter's page and styles, and the Worker files exactly as
// `deploy cloudflare` writes them.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { astroForWorker, PREVIEW_SCRIPT, workerEntry, wranglerConfig } from "../packages/outboard/dist/node/deploy.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = JSON.parse(readFileSync(join(root, "packages/outboard/package.json"), "utf8")).version;
const REPO = "https://github.com/nocodesupplyco/outboard";
const PACKAGE = "@nocodesupplyco/outboard";

const tracked = (dir) => execFileSync("git", ["ls-files", dir], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
const starter = (name) => Object.fromEntries(tracked(`examples/${name}`).map((f) => [relative(`examples/${name}`, f), readFileSync(join(root, f))]));
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** What a button's site starts with: nobody yet (the first person claims it), and no address. */
function fresh(files, name) {
  const config = JSON.parse(files["outboard/outboard.json"].toString());
  config.site = { name, url: "" };
  files["outboard/outboard.json"] = json(config);
  files["outboard/users.json"] = json({ $schema: "outboard-users/v0.1", users: [] });
}

function cloudflareAstro() {
  const files = starter("starter-astro");
  fresh(files, "My site");
  const pkg = JSON.parse(files["package.json"].toString());
  files["package.json"] = json({
    name: "outboard-site",
    version: "0.0.0",
    private: true,
    description: "A one-page Astro site with Outboard on it, on Cloudflare Workers",
    license: "MIT",
    type: "module",
    scripts: { dev: "astro dev", build: "astro build", deploy: "wrangler deploy" },
    dependencies: { "@astrojs/cloudflare": "^14.0.0", [PACKAGE]: `^${version}`, astro: pkg.dependencies.astro },
    devDependencies: { wrangler: "^4.0.0" },
    cloudflare: { label: "Outboard site", products: ["Workers"] },
  });
  const config = astroForWorker(`import { defineConfig } from "astro/config";\nimport outboard from "${PACKAGE}/astro";\n\n// Outboard: the route under /outboard and its loader on every page.\nexport default defineConfig({\n  integrations: [outboard()],\n});\n`, "main");
  if (!config) throw new Error("astroForWorker no longer understands the template's config");
  files["astro.config.mjs"] = config;
  files["src/worker.ts"] = workerEntry(false);
  // No date of today's: the template must not change every day.
  files["wrangler.jsonc"] = wranglerConfig({ name: "outboard-site", repo: "", branch: "main", screenshots: false, date: "2026-12-01" });
  files["scripts/upload-preview.mjs"] = PREVIEW_SCRIPT;
  files[".gitignore"] = `${files[".gitignore"].toString().trimEnd()}\n.dev.vars\n.wrangler/\n`;
  files["README.md"] = `# Outboard on Cloudflare Workers

A one-page Astro site with [Outboard](${REPO}) on it: sign in on the live
site, comment on it, edit it in place, and ask an agent for changes.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=${REPO}/tree/main/templates/cloudflare-astro)

## What the button does

1. Copies this site into a new repository on your GitHub.
2. Builds it and puts it online as a Worker on your Cloudflare account, and
   builds again on every push.

It asks for no keys: the one Outboard needs is for the new repository,
which doesn't exist until the button has run.

## Then, once

Open \`/outboard\` on your new site. It says what is left:

1. Make a GitHub token for the new repository, from the link on that page.
2. Add it to the Worker as a secret named \`OUTBOARD_GITHUB_TOKEN\`
   (Settings, then Variables and Secrets).
3. Reload the page, enter your name and email, and paste the token once
   more to show the site is yours. You are its admin; save a passkey when
   it offers.

That is all Outboard needs. It works out the repository from the build and
signs sessions with a key made from the token.

## Later

- **Your own domain**: add it to the Worker in Cloudflare's dashboard
  (Settings, then Domains & Routes), then set the site's address in
  Outboard's Settings.
- **Releases with previews**: clone your repository and run
  \`npx ${PACKAGE} deploy cloudflare\` once. It adds the two addresses a
  release's preview needs to \`wrangler.jsonc\`, and
  \`npx ${PACKAGE} deploy cloudflare --builds\` sets the preview command.
- **The built-in agent**: \`npm i @anthropic-ai/sdk\`, and add
  \`ANTHROPIC_API_KEY\` as a secret.
- **Check it**: \`npx ${PACKAGE} doctor\`.

The Worker needs Cloudflare's Workers Paid plan (an agent's turn runs longer
than the free plan allows). The page is \`src/pages/index.astro\`.

This folder is generated from \`examples/starter-astro\` by
\`scripts/make-templates.mjs\` in Outboard's repository.
`;
  return files;
}

function vercelNext() {
  const files = starter("starter-next");
  fresh(files, "My site");
  const pkg = JSON.parse(files["package.json"].toString());
  files["package.json"] = json({ ...pkg, name: "outboard-site", description: "A one-page Next.js site with Outboard on it, on Vercel", scripts: { dev: "next dev", build: "next build" }, dependencies: { ...pkg.dependencies, [PACKAGE]: `^${version}` } });
  const button = `https://vercel.com/new/clone?${new URLSearchParams({ "repository-url": `${REPO}/tree/main/templates/vercel-next`, "project-name": "outboard-site", "repository-name": "outboard-site" })}`;
  files["README.md"] = `# Outboard on Vercel

A one-page Next.js site with [Outboard](${REPO}) on it: sign in on the live
site, comment on it, edit it in place, and ask an agent for changes.

[![Deploy with Vercel](https://vercel.com/button)](${button})

## What the button does

1. Copies this site into a new repository on your GitHub.
2. Builds it and puts it online on your Vercel account, and builds again on
   every push. A release's branch gets its own preview.

## Then, once

Open \`/outboard\` on your new site. It says what is left:

1. Make a GitHub token for the new repository, from the link on that page.
2. Add it to the project as \`OUTBOARD_GITHUB_TOKEN\` (Settings, then
   Environment Variables, for every environment) and redeploy.
3. Reload the page, enter your name and email, and paste the token once
   more to show the site is yours. You are its admin; save a passkey when
   it offers.

That is all Outboard needs. Vercel tells it the repository and the live
address, and it signs sessions with a key made from the token.

## Later

- **Your own domain**: add it in Vercel (Settings, then Domains).
- **The built-in agent**: \`npm i @anthropic-ai/sdk\`, and add
  \`ANTHROPIC_API_KEY\`.
- **Check it**: \`npx ${PACKAGE} doctor --url https://your-site\`.

The page is \`app/page.tsx\`.

This folder is generated from \`examples/starter-next\` by
\`scripts/make-templates.mjs\` in Outboard's repository.
`;
  return files;
}

const templates = { "cloudflare-astro": cloudflareAstro(), "vercel-next": vercelNext() };
const check = process.argv.includes("--check");
const stale = [];
for (const [name, files] of Object.entries(templates)) {
  const dir = join(root, "templates", name);
  const walk = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => (n === "node_modules" || n === "dist" || n === ".next" || n === ".astro" || n === ".wrangler" ? [] : statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [relative(dir, join(d, n)).split("\\").join("/")])) : []);
  const there = new Set(walk(dir));
  for (const [file, content] of Object.entries(files)) {
    const bytes = Buffer.from(content);
    const path = join(dir, file);
    there.delete(file);
    if (existsSync(path) && readFileSync(path).equals(bytes)) continue;
    stale.push(`${name}/${file}`);
    if (!check) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
  }
  for (const file of there) {
    stale.push(`${name}/${file} (no longer made)`);
    if (!check) rmSync(join(dir, file));
  }
}
if (check && stale.length) {
  console.error(`templates/ is out of date. Run: pnpm build && node scripts/make-templates.mjs\n  ${stale.join("\n  ")}`);
  process.exit(1);
}
console.log(check ? "templates/ is up to date" : stale.length ? `wrote ${stale.length} file(s) under templates/` : "templates/ already up to date");
