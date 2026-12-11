// outboard — the command line.
//
//   outboard init --email <you@example.com> [--name <name>] [--site <name>] [--dir .] [--url <origin>] [--root outboard] [--no-commit]
//   outboard serve [--dir <path> | --proxy <url>] [--port 4400] [--host 127.0.0.1] [--root outboard] [--base /outboard] [--site-url <origin>]
//   outboard token --agent <id> [--scope main|<release>|*] [--url http://localhost:4400] [--root outboard]
//   outboard link <email> [--url <origin>] [--root outboard]
//   outboard eject <content|inbox|settings|thread> [--root outboard] [--force]
//   outboard doctor [--merge] [--root outboard]
//   outboard <command> --help | outboard --version

import { join, resolve } from "node:path";
import { createOutboard, connectCommand } from "../server/index.js";
import { VERSION } from "../server/version.js";
import { gitToplevel } from "../server/store.js";
import { doctor, eject, PIECES } from "./eject.js";
import { serve } from "./index.js";
import { initOutboard } from "./init.js";

const USAGE = `outboard — Outboard from the command line

  outboard init --email <you@example.com> [--name <name>] [--site <name>] [--dir <path>] [--url <origin>] [--root <dir>] [--no-commit]
      Set Outboard up in this repository: outboard.json and users.json (you, as
      admin) in outboard/, Outboard's secret kept out of git, one commit.

  outboard serve [--dir <path>] [--port 4400] [--host 127.0.0.1] [--root <dir>] [--base /outboard] [--site-url <origin>]
  outboard serve --proxy <url> [--port 4400] ...
      Serve Outboard's routes plus a folder of static files (or proxy another
      server), adding the loader's script tag to every HTML page. --site-url
      is where people reach the site, when that isn't outboard.json's.

  outboard token --agent <id> [--scope <release|main|*>] [--url <origin>] [--root <dir>]
      Print an agent token for the MCP queue and the \`claude mcp add\` command.

  outboard link <email> [--url <origin>] [--root <dir>]
      Print a sign-in link for someone in users.json, good for 7 days — how
      the first admin gets in on a deployment with no email set up. Signed
      with OUTBOARD_SECRET (the deployment's), else this checkout's.

  outboard eject <${Object.keys(PIECES).join("|")}> [--force]
      Copy one of Outboard's panels into outboard/mods/ejected/<piece>/ to
      change it as you like; Outboard draws your copy in place of its own. It
      imports Outboard's internals, which change between versions.

  outboard doctor [--merge]
      For each ejected piece, what changed in Outboard's copy since you ejected
      it (a diff), and anything it imports from internal that this version
      doesn't offer. --merge folds those changes into your copy (git
      merge-file, conflicts marked).

  --root is Outboard's folder (default <repo>/outboard), relative to here.
  --help (-h) prints this; --version (-v) prints Outboard's version.

  Run it as npx @nocodesupplyco/outboard <command>: the bare name
  "outboard" on npm is another project's package.
`;

function parse(argv: string[]): { command: string | undefined; flags: Record<string, string>; positional?: string } {
  const [command, ...rest] = argv;
  const flags: Record<string, string> = {};
  let positional: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (!arg.startsWith("--")) {
      if (i === 0 && (command === "link" || command === "eject")) {
        positional = arg;
        continue;
      }
      throw new Error(`Unexpected argument: ${arg}`);
    }
    const eq = arg.indexOf("=");
    if (eq !== -1) flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    else {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith("--")) flags[arg.slice(2)] = "true";
      else {
        flags[arg.slice(2)] = value;
        i++;
      }
    }
  }
  return { command, flags, ...(positional !== undefined ? { positional } : {}) };
}

/** A --url on this machine, as an origin: where `serve` would answer. Null for any other. */
function localOrigin(url: string | undefined): string | null {
  try {
    const u = new URL(url ?? "");
    return ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  // Asking for help or the version never runs a command.
  const args = process.argv.slice(2);
  if (args.some((a) => a === "--help" || a === "-h")) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.some((a) => a === "--version" || a === "-v")) {
    console.log(VERSION);
    return;
  }
  const { command, flags, positional } = parse(args);
  const root = flags.root ? resolve(process.cwd(), flags.root) : undefined;
  if (command === "init") {
    const result = await initOutboard({
      email: flags.email ?? "",
      ...(flags.name ? { name: flags.name } : {}),
      ...(flags.site ? { site: flags.site } : {}),
      ...(flags.dir ? { dir: flags.dir } : {}),
      ...(flags.url ? { url: flags.url } : {}),
      ...(flags.root ? { root: flags.root } : {}),
      commit: flags["no-commit"] !== "true",
    });
    const dir = flags.dir ?? ".";
    console.log(`Outboard is set up for “${result.site}”.`);
    for (const f of result.files) console.log(`  ${f}`);
    console.log(result.committed ? "  (committed)" : "  Not committed: commit these files so a release carries them.");
    console.log("");
    console.log("Next:");
    // The site's own address when --url names this machine; serve's port is the url's.
    const servedAt = localOrigin(flags.url) ?? "http://localhost:4400";
    const port = new URL(servedAt).port;
    console.log(`  npx @nocodesupplyco/outboard serve --dir ${dir}${flags.root ? ` --root ${flags.root}` : ""}${port && port !== "4400" ? ` --port ${port}` : ""}`);
    console.log(`  then open ${servedAt}/outboard and sign in as ${(flags.email ?? "").toLowerCase()}`);
    console.log("  (locally the sign-in link is shown on the page; then save a passkey under Settings › Profile)");
    return;
  }
  if (command === "eject" || command === "doctor") {
    const outboardDir = root ?? join((await gitToplevel(process.cwd())) ?? process.cwd(), "outboard");
    if (command === "eject") {
      if (!positional) throw new Error(`Name a piece to eject: ${Object.keys(PIECES).join(", ")}.`);
      const { files } = eject(outboardDir, positional, { force: flags.force === "true" });
      console.log(`Ejected ${positional}: Outboard now draws your copy.`);
      for (const f of files) console.log(`  ${f}`);
      console.log("");
      console.log("It builds with esbuild (npm i -D esbuild). After updating Outboard, run npx @nocodesupplyco/outboard doctor.");
      return;
    }
    const reports = doctor(outboardDir, { merge: flags.merge === "true" });
    if (!reports.length) console.log("Nothing is ejected.");
    let bad = false;
    for (const r of reports) {
      const state = r.conflicts !== undefined ? (r.conflicts ? `merged, ${r.conflicts} conflict(s) marked in your copy` : "merged cleanly") : r.changed ? "changed in Outboard since you ejected it" : "up to date";
      console.log(`${r.piece} (from ${r.from}): ${state}`);
      if (r.diff && r.conflicts === undefined) console.log(r.diff);
      for (const m of r.missing) console.log(`  @nocodesupplyco/outboard/mods/internal/${m} isn't in this version of Outboard.`);
      bad ||= r.missing.length > 0 || !!r.conflicts || (r.changed && r.conflicts === undefined);
    }
    if (bad) process.exitCode = 1;
    return;
  }
  if (command === "serve") {
    // A folder of pages by default: the one this runs in.
    if (!flags.dir && !flags.proxy) flags.dir = ".";
    const port = flags.port ? Number(flags.port) : 4400;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Not a port: ${flags.port}`);
    const served = await serve({
      port,
      ...(flags.host ? { host: flags.host } : {}),
      ...(flags.dir ? { dir: resolve(process.cwd(), flags.dir) } : {}),
      ...(flags.proxy ? { proxy: flags.proxy } : {}),
      ...(root ? { root } : {}),
      ...(flags.base ? { basePath: flags.base } : {}),
      ...(flags["site-url"] ? { siteUrl: flags["site-url"] } : {}),
    });
    const service = await served.outboard.service();
    const { users } = await service.settings();
    console.log(`Outboard on ${served.url}`);
    console.log(`  ${flags.dir ? `serving ${resolve(process.cwd(), flags.dir)}` : `proxying ${flags.proxy}`}`);
    console.log(`  Outboard files in ${service.root} (${users.length} ${users.length === 1 ? "person" : "people"} can sign in)`);
    console.log(`  Sign in: ${served.url}${served.outboard.basePath}`);
    if (!process.env.OUTBOARD_GITHUB_REPO) console.log("  Saving to this checkout: for development and staging, not a live site. Changes outside a release are saved straight to the checked-out draft, with no publish step. A live site sets OUTBOARD_GITHUB_REPO.");
    if (!users.length) console.log("  Nobody can sign in yet: run `npx @nocodesupplyco/outboard init --email you@example.com`.");
    const stop = () => {
      void served.close().then(() => process.exit(0));
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return;
  }
  if (command === "link") {
    const email = (positional ?? flags.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("link needs an email, e.g. outboard link you@example.com.");
    const outboard = createOutboard({ ...(root ? { root } : {}), ...(flags.base ? { basePath: flags.base } : {}) });
    const { users, config } = await (await outboard.service()).settings();
    const person = users.find((u) => u.email === email);
    if (!person) throw new Error(`${email} isn’t in users.json, so no link would sign them in. Add them first (outboard init, or Settings › People).`);
    const origin = (flags.url ?? config.site.url ?? "http://localhost:4400").replace(/\/+$/, "");
    console.log(await outboard.signInLink(email, origin));
    console.error("");
    console.error(`Signs in ${person.name} for 7 days, or until they save a passkey. Treat it like a password.`);
    if (!process.env.OUTBOARD_SECRET) console.error("Signed with this checkout's secret: for a deployment, set OUTBOARD_SECRET to the deployment's first.");
    return;
  }
  if (command === "token") {
    const agent = (flags.agent ?? "").toLowerCase();
    if (!/^[a-z0-9-]+$/.test(agent)) throw new Error("token needs --agent <id>, e.g. --agent claude.");
    const scope = flags.scope ?? "*";
    if (scope !== "*" && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(scope)) throw new Error(`Not a scope: ${scope}`);
    const outboard = createOutboard({ ...(root ? { root } : {}), ...(flags.base ? { basePath: flags.base } : {}) });
    const { config } = await (await outboard.service()).settings();
    if (!config.agents.some((a) => a.id === agent)) console.error(`Note: outboard.json has no agent “${agent}” (it has ${config.agents.map((a) => a.id).join(", ")}). The token will be refused until it does.`);
    const token = await outboard.agentToken(agent, scope);
    const origin = (flags.url ?? "http://localhost:4400").replace(/\/+$/, "");
    console.log(token);
    console.log("");
    console.log(`Connect Claude Code as ${agent}:`);
    console.log(`  ${connectCommand(`${origin}${outboard.basePath}/mcp`, token, `outboard-${agent}`)}`);
    console.error("");
    console.error(`Good for 90 days, or until an admin ends ${agent}’s keys (its "tokensFrom" in outboard.json). Treat it like a password.`);
    return;
  }
  process.stdout.write(USAGE);
  if (command && command !== "help" && command !== "--help") process.exit(1);
}

main().catch((error) => {
  console.error(`outboard: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
