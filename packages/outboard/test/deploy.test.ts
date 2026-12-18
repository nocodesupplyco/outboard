// `outboard deploy cloudflare` and doctor's hosting check: the files written,
// the secret's path to wrangler, and what is left for a person.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { astroForWorker, checkBuildSkips, checkHosting, skipBuildCommand, connectBuilds, deployCloudflare, githubRepo, readJsonc, runIn, tokenLink, withVar, workerName, workersDevUrl, wranglerConfig, type Ran, type Run } from "../src/node/deploy.js";

const ASTRO = `import { defineConfig } from "astro/config";
import outboard from "@nocodesupplyco/outboard/astro";

export default defineConfig({
  integrations: [outboard()],
});
`;

function site(): string {
  const dir = mkdtempSync(join(tmpdir(), "outboard-deploy-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Mira Okafor");
  git("config", "user.email", "mira@example.org");
  git("remote", "add", "origin", "git@github.com:okafor/ceramics.git");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { build: "astro build" }, dependencies: { astro: "^7.0.0", "@nocodesupplyco/outboard": "^0.1.0" } }));
  writeFileSync(join(dir, "package-lock.json"), "{}");
  writeFileSync(join(dir, "astro.config.mjs"), ASTRO);
  mkdirSync(join(dir, "outboard"));
  writeFileSync(join(dir, "outboard/outboard.json"), `${JSON.stringify({ site: { name: "Okafor Ceramics", url: "http://localhost:4321" } }, null, 2)}\n`);
  return dir;
}

/** wrangler and the package manager, pretended; git is the real one. */
function fake(dir: string, o: { signedIn?: boolean; secrets?: string[] } = {}): { run: Run; calls: { line: string; input?: string }[] } {
  const real = runIn(dir);
  const calls: { line: string; input?: string }[] = [];
  const secrets = new Set(o.secrets ?? []);
  const ok = (stdout = ""): Ran => ({ code: 0, stdout, stderr: "" });
  const run: Run = async (command, args, options) => {
    if (command === "git") return real(command, args, options);
    const line = `${command} ${args.join(" ")}`;
    calls.push({ line, ...(options?.input !== undefined ? { input: options.input } : {}) });
    if (line === "npx wrangler whoami") return o.signedIn === false ? { code: 1, stdout: "You are not authenticated. Please run `wrangler login`.", stderr: "" } : ok("You are logged in");
    if (line === "npx wrangler deploy") return ok("Uploaded okafor-ceramics\nDeployed okafor-ceramics triggers\n  https://okafor-ceramics.mira.workers.dev\n");
    if (line === "npx wrangler secret list") return ok(JSON.stringify([...secrets].map((name) => ({ name, type: "secret_text" }))));
    if (line.startsWith("npx wrangler secret put ")) secrets.add(args[3]!);
    return ok();
  };
  return { run, calls };
}

describe("the pieces", () => {
  it("reads a GitHub remote, and no other host's", () => {
    expect(githubRepo("git@github.com:okafor/ceramics.git\n")).toBe("okafor/ceramics");
    expect(githubRepo("https://github.com/okafor/ceramics")).toBe("okafor/ceramics");
    expect(githubRepo("https://gitlab.com/okafor/ceramics.git")).toBeNull();
  });

  it("names a Worker from a site", () => {
    expect(workerName("Okafor Ceramics & Co.")).toBe("okafor-ceramics-co");
    expect(workerName("  ")).toBe("site");
  });

  it("fills in GitHub's new-token page for the repository's owner, with the two permissions", () => {
    const url = new URL(tokenLink("okafor/ceramics"));
    expect(url.origin + url.pathname).toBe("https://github.com/settings/personal-access-tokens/new");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ target_name: "okafor", contents: "write", pull_requests: "write", name: "Outboard: ceramics" });
  });

  it("sets the Astro config up for a Worker, once", () => {
    const out = astroForWorker(ASTRO, "main")!;
    expect(out).toContain(`import cloudflare from "@astrojs/cloudflare";`);
    expect(out).toContain(`adapter: cloudflare({ prerenderEnvironment: "node", imageService: "passthrough" }),`);
    expect(out).toContain(`outboard({ defaultBranch: "main", drafts: "on-request" })`);
    expect(astroForWorker(out, "main")).toBe(out);
    // Options of the site's own are kept.
    expect(astroForWorker(ASTRO.replace("outboard()", `outboard({ root: "./outboard" })`), "trunk")).toContain(`outboard({ defaultBranch: "trunk", drafts: "on-request", root: "./outboard" })`);
    // Another adapter is the site's choice: nothing is guessed.
    expect(astroForWorker(ASTRO.replace("integrations", "adapter: node(),\n  integrations"), "main")).toBeNull();
  });

  it("writes a wrangler.jsonc that reads back, and sets a variable in it", () => {
    const source = wranglerConfig({ name: "okafor-ceramics", repo: "okafor/ceramics", branch: "main", screenshots: true, date: "2026-12-13" });
    const config = readJsonc(source)!;
    expect(config).toMatchObject({ name: "okafor-ceramics", compatibility_flags: ["nodejs_compat", "global_fetch_strictly_public"], browser: { binding: "OUTBOARD_BROWSER" }, vars: { OUTBOARD_GITHUB_REPO: "okafor/ceramics", OUTBOARD_DEFAULT_BRANCH: "main" } });
    const withUrl = withVar(source, "OUTBOARD_URL", "https://okafor-ceramics.mira.workers.dev")!;
    expect((readJsonc(withUrl)!.vars as Record<string, string>).OUTBOARD_URL).toBe("https://okafor-ceramics.mira.workers.dev");
    expect((readJsonc(withVar(withUrl, "OUTBOARD_URL", "https://okafor.example")!)!.vars as Record<string, string>).OUTBOARD_URL).toBe("https://okafor.example");
    expect(withVar(`{ "name": "x" }`, "OUTBOARD_URL", "https://x.example")).toBeNull();
  });

  it("finds the Worker's address in what wrangler printed", () => {
    expect(workersDevUrl("Deployed\n  https://okafor-ceramics.mira.workers.dev (1.2 sec)", "okafor-ceramics")).toBe("https://okafor-ceramics.mira.workers.dev");
    expect(workersDevUrl("https://other.mira.workers.dev", "okafor-ceramics")).toBeNull();
  });
});

describe("deployCloudflare", () => {
  it("writes the Worker's files, deploys, and hands the secret to wrangler without printing it", async () => {
    const dir = site();
    const { run, calls } = fake(dir);
    const said: string[] = [];
    const result = await deployCloudflare({ cwd: dir, run, log: (l) => said.push(l), githubToken: "github_pat_abc", link: async (secret, origin) => `${origin}/outboard/signin?with=${secret.length}`, now: new Date("2026-12-13T00:00:00Z") });

    expect(result.url).toBe("https://okafor-ceramics.mira.workers.dev");
    expect(result.changed).toEqual(["src/worker.ts", "wrangler.jsonc", "scripts/upload-preview.mjs", "astro.config.mjs", "outboard/outboard.json"]);
    const config = readJsonc(readFileSync(join(dir, "wrangler.jsonc"), "utf8"))!;
    expect(config.vars).toEqual({ OUTBOARD_PREVIEW_URL: "https://{branch}-okafor-ceramics.mira.workers.dev", OUTBOARD_URL: "https://okafor-ceramics.mira.workers.dev", OUTBOARD_GITHUB_REPO: "okafor/ceramics", OUTBOARD_DEFAULT_BRANCH: "main" });
    expect(config.browser).toBeUndefined();
    expect(readFileSync(join(dir, "src/worker.ts"), "utf8")).toContain(`export { OutboardAgent } from "@nocodesupplyco/outboard/cloudflare/agent";`);
    expect(JSON.parse(readFileSync(join(dir, "outboard/outboard.json"), "utf8")).site.url).toBe("https://okafor-ceramics.mira.workers.dev");

    expect(calls.map((c) => c.line)).toEqual([
      "npm install @astrojs/cloudflare@14",
      "npm install -D wrangler",
      "npx wrangler whoami",
      "npm run build",
      "npx wrangler deploy",
      "npx wrangler secret list",
      "npx wrangler secret put OUTBOARD_SECRET",
      "npx wrangler secret put OUTBOARD_GITHUB_TOKEN",
      "npm run build",
      "npx wrangler deploy",
    ]);
    // The secret: 32 random bytes, on wrangler's stdin, and nowhere a person or a log reads.
    const secret = calls.find((c) => c.line.endsWith("put OUTBOARD_SECRET"))!.input!;
    expect(Buffer.from(secret, "base64")).toHaveLength(32);
    expect(calls.find((c) => c.line.endsWith("put OUTBOARD_GITHUB_TOKEN"))!.input).toBe("github_pat_abc");
    const everything = [...said, ...result.todo, ...calls.map((c) => c.line), readFileSync(join(dir, "wrangler.jsonc"), "utf8")].join("\n");
    expect(everything).not.toContain(secret);
    expect(everything).not.toContain("github_pat_abc");
    expect(result.signIn).toBe("https://okafor-ceramics.mira.workers.dev/outboard/signin?with=44");
    expect(result.todo).toHaveLength(1);
    expect(result.todo[0]).toContain("deploy cloudflare --builds");
  });

  it("run again, keeps the files and the Worker's secret, and deploys once", async () => {
    const dir = site();
    await deployCloudflare({ cwd: dir, run: fake(dir).run, githubToken: "t" });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { build: "astro build" }, dependencies: { astro: "^7.0.0", "@astrojs/cloudflare": "^14.0.0" }, devDependencies: { wrangler: "^4.0.0" } }));
    const { run, calls } = fake(dir, { secrets: ["OUTBOARD_SECRET", "OUTBOARD_GITHUB_TOKEN"] });
    const result = await deployCloudflare({ cwd: dir, run, link: async () => "never" });
    expect(result.changed).toEqual([]);
    expect(result.signIn).toBeNull();
    expect(calls.map((c) => c.line)).toEqual(["npx wrangler whoami", "npm run build", "npx wrangler deploy", "npx wrangler secret list"]);
  });

  it("takes the live branch from the site's own settings, not the branch checked out", async () => {
    const dir = site();
    await deployCloudflare({ cwd: dir, run: fake(dir).run, githubToken: "t" });
    execFileSync("git", ["checkout", "-q", "-b", "outboard/spring"], { cwd: dir });
    const said: string[] = [];
    const { run, calls } = fake(dir);
    await deployCloudflare({ cwd: dir, run, dryRun: true, log: (l) => said.push(l) });
    expect(said[0]).toBe("Worker “okafor-ceramics” for okafor/ceramics, live from main.");
    // The Astro config has its adapter and Outboard's options: a dry run doesn't say it would add them.
    expect(said.join("\n")).not.toContain("astro.config.mjs");
    expect(calls).toEqual([]);
    // A fresh site with no origin/HEAD falls back to the branch checked out, and git's complaint isn't asked for.
    const fresh = site();
    const git: string[] = [];
    const freshSaid: string[] = [];
    const real = fake(fresh).run;
    await deployCloudflare({ cwd: fresh, run: (c, a, o) => (c === "git" && git.push(a.join(" ")), real(c, a, o)), dryRun: true, log: (l) => freshSaid.push(l) });
    expect(git).toContain("symbolic-ref --quiet --short refs/remotes/origin/HEAD");
    expect(freshSaid[0]).toContain("live from main");
  });

  it("a dry run on a config with its own adapter line names only what is missing", async () => {
    const dir = site();
    writeFileSync(join(dir, "astro.config.mjs"), `import { defineConfig } from "astro/config";\nimport cloudflare from "@astrojs/cloudflare";\nimport outboard from "@nocodesupplyco/outboard/astro";\nconst dev = process.argv.includes("dev");\nexport default defineConfig({\n  adapter: dev ? undefined : cloudflare({}),\n  integrations: [outboard()],\n});\n`);
    const said: string[] = [];
    await deployCloudflare({ cwd: dir, run: fake(dir).run, dryRun: true, log: (l) => said.push(l) });
    const line = said.find((l) => l.includes("astro.config.mjs"))!;
    expect(line).toBe("  would add Outboard's live branch and on-request releases to astro.config.mjs");
  });

  it("with no token to give, says where the person makes one and how they set it", async () => {
    const dir = site();
    const result = await deployCloudflare({ cwd: dir, run: fake(dir).run });
    expect(result.todo[0]).toContain("https://github.com/settings/personal-access-tokens/new?");
    expect(result.todo[0]).toContain("npx wrangler secret put OUTBOARD_GITHUB_TOKEN");
  });

  it("stops before writing anything when wrangler isn't signed in", async () => {
    const dir = site();
    await expect(deployCloudflare({ cwd: dir, run: fake(dir, { signedIn: false }).run })).rejects.toThrow("npx wrangler login");
    expect(existsSync(join(dir, "wrangler.jsonc"))).toBe(false);
  });

  it("a dry run changes nothing and runs nothing but git", async () => {
    const dir = site();
    const { run, calls } = fake(dir);
    const said: string[] = [];
    await deployCloudflare({ cwd: dir, run, dryRun: true, log: (l) => said.push(l) });
    expect(calls).toEqual([]);
    expect(existsSync(join(dir, "wrangler.jsonc"))).toBe(false);
    expect(said.join("\n")).toContain("would write wrangler.jsonc");
  });

  it("refuses a site that isn't ready, in words", async () => {
    const newer = site();
    writeFileSync(join(newer, "package.json"), JSON.stringify({ dependencies: { astro: "^7.0.0", "@astrojs/cloudflare": "^15.0.0" } }));
    await expect(deployCloudflare({ cwd: newer, run: fake(newer).run })).rejects.toThrow("install @astrojs/cloudflare@14");
    const dir = site();
    execFileSync("git", ["remote", "remove", "origin"], { cwd: dir });
    await expect(deployCloudflare({ cwd: dir, run: fake(dir).run })).rejects.toThrow("no GitHub remote named origin");
  });
});

describe("connectBuilds", () => {
  it("connects the Worker to its repository with Outboard's build settings", async () => {
    const dir = site();
    await deployCloudflare({ cwd: dir, run: fake(dir).run, githubToken: "t" });
    const { run } = fake(dir);
    const wrapped: Run = async (c, a, o) => (a.join(" ") === "wrangler auth token --json" ? { code: 0, stdout: `{"type":"oauth","token":"cf-token"}`, stderr: "" } : run(c, a, o));
    const asked: { url: string; body?: unknown; auth?: string }[] = [];
    const answer = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], result }), { status: 200 });
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      asked.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), ...(init?.headers ? { auth: (init.headers as Record<string, string>).Authorization } : {}) });
      if (url.endsWith("/accounts")) return answer([{ id: "acc1", name: "Mira" }]);
      if (url.endsWith("/workers/scripts")) return answer([{ id: "okafor-ceramics", tag: "tag1" }]);
      if (url === "https://api.github.com/repos/okafor/ceramics") return new Response(JSON.stringify({ id: 42, name: "ceramics", owner: { id: 7, login: "okafor" } }));
      if (url.endsWith("/builds/tokens")) return answer([{ build_token_uuid: "bt1" }]);
      return answer({});
    }) as typeof fetch;
    const got = await connectBuilds({ cwd: dir, run: wrapped, fetch: fetcher });
    expect(got.connected).toBe(true);
    const post = asked.find((a) => a.url.endsWith("/accounts/acc1/builds/workers"))!;
    expect(post.auth).toBe("Bearer cf-token");
    expect(post.body).toMatchObject({
      script_tag: "tag1",
      git_repository: { provider_type: "github", provider_account_id: "7", provider_account_name: "okafor", repo_id: "42", repo_name: "ceramics", branch: "main" },
      production_settings: { build_command: "npm ci && npx astro build", deploy_command: "npx wrangler deploy", build_token_uuid: "bt1", path_excludes: ["outboard/*"] },
      previews_enabled: true,
      previews_base_config: { deploy_command: "node scripts/upload-preview.mjs" },
    });
    // GitHub is never sent Cloudflare's sign-in.
    expect(asked.find((a) => a.url.startsWith("https://api.github.com"))!.auth).toBeUndefined();
  });

  it("says why when Cloudflare refuses, with the settings for the dashboard", async () => {
    const dir = site();
    const fetcher = (async () => new Response(JSON.stringify({ success: false, errors: [{ message: "Authentication error" }] }), { status: 403 })) as typeof fetch;
    const prev = process.env.CLOUDFLARE_API_TOKEN;
    process.env.CLOUDFLARE_API_TOKEN = "x";
    try {
      const got = await connectBuilds({ cwd: dir, run: fake(dir).run, fetch: fetcher });
      expect(got).toMatchObject({ connected: false, settings: { preview: "node scripts/upload-preview.mjs" } });
      expect(got.connected === false && got.why).toContain("Authentication error");
    } finally {
      if (prev === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prev;
    }
  });
});

describe("checkHosting", () => {
  const live = (o: { branch?: string; page?: Response } = {}) =>
    (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path === "/outboard/api/build") return new Response(JSON.stringify({ branch: o.branch ?? "main", commit: "abc" }), { headers: { "Content-Type": "application/json" } });
      if (path === "/outboard/loader.js") return new Response("x", { headers: { "Content-Type": "text/javascript" } });
      return o.page ?? new Response("<html>Sign in</html>");
    }) as typeof fetch;

  it("passes a site this command set up", async () => {
    const dir = site();
    await deployCloudflare({ cwd: dir, run: fake(dir).run, githubToken: "t" });
    const findings = await checkHosting({ cwd: dir, fetch: live() });
    expect(findings.filter((f) => !f.ok)).toEqual([]);
    expect(findings.length).toBeGreaterThan(12);
  });

  it("names each problem with its fix", async () => {
    const dir = site();
    await deployCloudflare({ cwd: dir, run: fake(dir).run, githubToken: "t" });
    const file = join(dir, "wrangler.jsonc");
    writeFileSync(file, withVar(readFileSync(file, "utf8").replace(`, "global_fetch_strictly_public"`, ""), "OUTBOARD_GITHUB_TOKEN", "github_pat_oops")!);
    const findings = await checkHosting({ cwd: dir, fetch: live({ branch: "outboard/spring", page: new Response("OUTBOARD_GITHUB_REPO is set, so Outboard keeps everything in GitHub: set OUTBOARD_GITHUB_TOKEN", { status: 503 }) }) });
    const bad = findings.filter((f) => !f.ok);
    expect(bad.map((f) => f.what)).toEqual(["global_fetch_strictly_public is on", "OUTBOARD_GITHUB_TOKEN is in wrangler.jsonc", "the live site is built from main", "the Worker has no GitHub token"]);
    expect(bad.every((f) => !!f.fix)).toBe(true);
    // A finding never repeats a secret it found.
    expect(JSON.stringify(findings)).not.toContain("github_pat_oops");
  });

  it("flags a wildcard route on the site's Worker, and a release address with no router", async () => {
    const dir = site();
    await deployCloudflare({ cwd: dir, run: fake(dir).run, githubToken: "t" });
    const file = join(dir, "wrangler.jsonc");
    const name = readJsonc(readFileSync(file, "utf8"))!.name as string;
    writeFileSync(file, withVar(readFileSync(file, "utf8"), "OUTBOARD_RELEASE_URL", "https://{branch}.okafor.example")!.replace(`"workers_dev"`, `"routes": [{ "pattern": "*.okafor.example/*", "zone_name": "okafor.example" }],\n  "workers_dev"`));
    // Nothing opens at a release that doesn't exist.
    const net = (async (input: RequestInfo | URL, init?: RequestInit) => (new URL(String(input)).hostname === "outboard-doctor.okafor.example" ? new Response("no such release", { status: 502 }) : live()(input, init))) as typeof fetch;
    const bad = async () => (await checkHosting({ cwd: dir, fetch: net })).filter((f) => !f.ok).map((f) => f.what);
    expect(await bad()).toEqual(["the site's Worker has the wildcard route *.okafor.example/*", "the release router is set up"]);
    // The route moved to a router Worker with no assets, bound to the site's.
    writeFileSync(file, readFileSync(file, "utf8").replace(`"routes": [{ "pattern": "*.okafor.example/*", "zone_name": "okafor.example" }],\n  `, ""));
    writeFileSync(join(dir, "wrangler.releases.jsonc"), JSON.stringify({ name: `${name}-releases`, main: "./src/release-router.ts", routes: [{ pattern: "*.okafor.example/*", zone_name: "okafor.example" }], services: [{ binding: "OUTBOARD_SITE", service: name }] }));
    expect(await bad()).toEqual([]);
  });

  it("asks whether a release's address on the site's own domain answers", async () => {
    const dir = site();
    await deployCloudflare({ cwd: dir, run: fake(dir).run, githubToken: "t" });
    const file = join(dir, "wrangler.jsonc");
    const name = readJsonc(readFileSync(file, "utf8"))!.name as string;
    writeFileSync(file, withVar(readFileSync(file, "utf8"), "OUTBOARD_RELEASE_URL", "https://{branch}.okafor.example")!);
    writeFileSync(join(dir, "wrangler.releases.jsonc"), JSON.stringify({ name: `${name}-releases`, main: "./src/release-router.ts", routes: [{ pattern: "*.okafor.example/*", zone_name: "okafor.example" }], services: [{ binding: "OUTBOARD_SITE", service: name }] }));
    const asked: string[] = [];
    const net = (down: boolean) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        asked.push(String(input));
        if (new URL(String(input)).hostname === "outboard-doctor.okafor.example") {
          if (down) throw new TypeError("fetch failed");
          return new Response("no such release", { status: 502 });
        }
        return live()(input, init);
      }) as typeof fetch;
    const bad = (await checkHosting({ cwd: dir, fetch: net(true) })).filter((f) => !f.ok);
    expect(bad.map((f) => f.what)).toEqual(["a release's address on your domain resolves"]);
    expect(bad[0]!.fix).toContain("*.okafor.example");
    expect(asked).toContain("https://outboard-doctor.okafor.example/outboard/api/build");
    // No release is asked for by name: any answer over https passes.
    expect((await checkHosting({ cwd: dir, fetch: net(false) })).filter((f) => !f.ok)).toEqual([]);
    // A page opening there is the live site's own file: the old route is still in Cloudflare.
    const stale = (async (input: RequestInfo | URL, init?: RequestInit) => (new URL(String(input)).hostname === "outboard-doctor.okafor.example" ? new Response("<h1>Home</h1>", { headers: { "Content-Type": "text/html" } }) : live()(input, init))) as typeof fetch;
    const left = (await checkHosting({ cwd: dir, fetch: stale })).filter((f) => !f.ok);
    expect(left.map((f) => f.what)).toEqual(["a release's address doesn't show the live site"]);
    expect(left[0]!.fix).toContain("Workers Routes");
  });

  it("checks a site on any host by its address", async () => {
    const dir = mkdtempSync(join(tmpdir(), "outboard-check-"));
    const findings = await checkHosting({ cwd: dir, url: "https://okafor.example/", fetch: live() });
    expect(findings.map((f) => f.ok)).toEqual([true, true, true]);
    expect(await checkHosting({ cwd: dir })).toMatchObject([{ ok: false, what: "no hosting found to check" }]);
  });
});

describe("checkBuildSkips", () => {
  it("says nothing where the host keeps no settings file here", () => {
    expect(checkBuildSkips({ cwd: mkdtempSync(join(tmpdir(), "outboard-skips-")) })).toEqual([]);
  });

  it("asks Netlify and Vercel for a command that skips a build of Outboard's own files", () => {
    const dir = mkdtempSync(join(tmpdir(), "outboard-skips-"));
    writeFileSync(join(dir, "netlify.toml"), '[build]\n  command = "npm run build"\n');
    writeFileSync(join(dir, "vercel.json"), "{}");
    const bad = checkBuildSkips({ cwd: dir });
    expect(bad.map((f) => f.ok)).toEqual([false, false]);
    expect(bad[0]!.fix).toContain(`ignore = "! git diff --name-only $CACHED_COMMIT_REF $COMMIT_REF | grep -qv '^outboard/'"`);
    expect(bad[1]!.fix).toContain(`"ignoreCommand": "! git diff --name-only HEAD^ HEAD | grep -qv '^outboard/'"`);
    writeFileSync(join(dir, "netlify.toml"), '[build]\n  ignore = "exit 1"\n');
    writeFileSync(join(dir, "vercel.json"), '{ "ignoreCommand": "exit 1" }');
    expect(checkBuildSkips({ cwd: dir }).map((f) => f.ok)).toEqual([true, true]);
  });

  it("the command skips a comment's commit, and builds for a page or the site's content", () => {
    const dir = mkdtempSync(join(tmpdir(), "outboard-skips-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Mira");
    git("config", "user.email", "mira@example.org");
    const commit = (file: string) => {
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), String(Math.random()));
      git("add", "-A");
      git("commit", "-q", "-m", file);
    };
    // Exit 0 skips the build.
    const skips = (corpus: boolean) => {
      try {
        execFileSync("sh", ["-c", skipBuildCommand("outboard", "HEAD^", "HEAD", corpus)], { cwd: dir, stdio: "pipe" });
        return true;
      } catch {
        return false;
      }
    };
    commit("index.html");
    commit("outboard/threads/main/1.json");
    expect(skips(false)).toBe(true);
    expect(skips(true)).toBe(true);
    commit("outboard/content/pages/home.json");
    expect(skips(true)).toBe(false);
    commit("index.html");
    expect(skips(false)).toBe(false);
    commit("outboard/users.json");
    commit("outboardish.html");
    expect(skips(false)).toBe(false);
  });
});
