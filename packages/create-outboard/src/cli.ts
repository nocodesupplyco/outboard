#!/usr/bin/env node
// npm create outboard — Outboard on a site in one step.
//
//   npm create outboard [-- --email <you@example.com>] [--name <name>] [--site <name>]
//
// It finds what kind of site this folder is, asks for the email of the
// person who signs in first, installs @nocodesupplyco/outboard, runs its
// `init` (which writes and commits Outboard's own files), and adds Outboard
// to the site's config. What it changes in the site's own files is left
// uncommitted, for the person to read.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { ADDRESS, PACKAGE, bind, detect, installCommand, type SiteKind } from "./setup.js";

const USAGE = `create-outboard — set Outboard up on this site

  npm create outboard
  npm create outboard -- --email <you@example.com> [--name <name>] [--site <name>]

  Run it in your site's folder. It installs ${PACKAGE}, sets it
  up with you as admin, and adds it to an Astro or Next.js site's config.
  --email is who signs in first; without it, you are asked.
`;

const KIND: Record<SiteKind, string> = {
  astro: "an Astro site",
  next: "a Next.js site",
  html: "a plain HTML site",
  other: "a site with its own dev server",
};

const shell = process.platform === "win32";
const cwd = process.cwd();

function flags(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const eq = arg.indexOf("=");
    if (eq !== -1) out[arg.slice(2, eq)] = arg.slice(eq + 1);
    else {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) out[arg.slice(2)] = "true";
      else {
        out[arg.slice(2)] = value;
        i++;
      }
    }
  }
  return out;
}

const git = (args: string[]): string | null => {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
};

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** Outboard's own command: the installed one, else fetched by its full name. */
function outboardCommand(): [string, string[]] {
  try {
    const manifest = createRequire(join(cwd, "package.json")).resolve(`${PACKAGE}/package.json`);
    return [process.execPath, [join(dirname(manifest), "bin/outboard.js")]];
  } catch {
    return ["npx", ["--yes", `${PACKAGE}@latest`]];
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.some((a) => a === "--help" || a === "-h")) {
    process.stdout.write(USAGE);
    return;
  }
  const given = flags(args);
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  // Outboard keeps everything in git, so there has to be a repository.
  if (git(["rev-parse", "--show-toplevel"]) === null) {
    const yes = interactive && !/^n/i.test(await ask("This folder isn't a git repository yet, and Outboard keeps everything in git. Start one here? (Y/n) "));
    if (!yes || git(["init"]) === null) throw new Error("Run `git init` here first, or run this inside your site's repository.");
  }
  const repoRoot = git(["rev-parse", "--show-toplevel"]) ?? cwd;

  const site = detect(cwd);
  console.log(`Found ${KIND[site.kind]}.`);
  if (site.note) console.log(site.note);

  const setUp = existsSync(join(repoRoot, "outboard/outboard.json"));
  let email = (given.email ?? "").trim().toLowerCase();
  if (!setUp && !email) {
    if (!interactive) throw new Error("Say who signs in first: npm create outboard -- --email you@example.com");
    const mine = git(["config", "user.email"]) ?? "";
    email = ((await ask(`The email you'll sign in with${mine ? ` (${mine})` : ""}: `)) || mine).toLowerCase();
  }
  if (!setUp && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`“${email}” isn't an email address.`);

  if (site.hasPackage && !site.installed) {
    const [command, commandArgs] = installCommand(site.manager);
    console.log(`\nInstalling ${PACKAGE}…`);
    if (spawnSync(command, commandArgs, { cwd, stdio: "inherit", shell }).status !== 0) throw new Error(`${command} ${commandArgs.join(" ")} failed. Fix that, then run this again.`);
  }

  const [command, commandArgs] = outboardCommand();
  if (setUp) console.log("\nOutboard is already set up here (outboard/outboard.json), so that is left as it is.");
  else {
    const init = [...commandArgs, "init", "--email", email];
    for (const flag of ["name", "site"]) if (given[flag]) init.push(`--${flag}`, given[flag]);
    if (ADDRESS[site.kind] !== ADDRESS.html) init.push("--url", ADDRESS[site.kind]);
    const result = spawnSync(command, init, { cwd, encoding: "utf8", stdio: ["inherit", "pipe", "inherit"], shell: shell && command === "npx" });
    if (result.status !== 0) throw new Error("Outboard's init didn't finish; what it said is above.");
    // init ends with how to start a plain HTML site; the right next step for this site is said below.
    console.log(`\n${result.stdout.split(/\n+Next:/)[0]!.trimEnd()}`);
  }

  const installedNow = site.hasPackage && !site.installed;
  const bound = bind(cwd, site.kind);
  const changed = [...(installedNow ? ["package.json"] : []), ...bound.changed];
  const todo = bound.todo;
  if (changed.length) {
    console.log("\nAdded Outboard to your site (not committed, so you can read it first):");
    for (const file of changed) console.log(`  ${file}`);
  }
  if (todo.length) {
    console.log("\nLeft for you to add:");
    for (const line of todo) console.log(`  ${line}`);
  }

  const run = `${site.manager}${site.manager === "npm" ? " run" : ""} dev`;
  const serve = `npx ${PACKAGE} serve`;
  console.log("\nNext:");
  if (site.kind === "html") console.log(`  ${serve}`);
  else if (site.kind === "other") console.log(`  Start your site, then in another terminal (with your site's own address):\n  ${serve} --proxy http://localhost:3000`);
  else console.log(`  ${run}`);
  console.log(`  Then open ${ADDRESS[site.kind]}/outboard${email ? ` and sign in as ${email}` : " and sign in"}.`);
  console.log("  On your own machine the sign-in link shows on the page.");
  if (site.kind === "astro") console.log(`\nTo put it online on Cloudflare: npx ${PACKAGE} deploy cloudflare`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
