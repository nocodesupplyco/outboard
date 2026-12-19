// A site made from a deploy button: one secret (the GitHub token), no
// users yet. The repository and the signing key are worked out, and the
// first person claims the site with the token.
import { describe, expect, it } from "vitest";
import { memoryStore } from "../src/server/index.js";
import { deployRepo, derivedSecret, repoOfRemote } from "../src/server/hosted.js";
import { client, CONFIG, testOutboard } from "./helpers.js";

const TOKEN = "github_pat_0123456789abcdefghijklmnopqrstuvwxyz";
const LIVE = "https://site.example.workers.dev";

function fresh(config: unknown = { ...CONFIG, site: { name: "Test Site", url: "http://localhost:4420" } }) {
  const store = memoryStore({ files: { "outboard/users.json": JSON.stringify({ $schema: "outboard-users/v0.1", users: [] }), "outboard/outboard.json": JSON.stringify(config) } });
  return testOutboard({ store, dev: false, setupCode: TOKEN });
}

const post = (outboard: ReturnType<typeof fresh>["outboard"], body: unknown, origin = LIVE) =>
  outboard.handle(new Request(`${origin}/outboard/api/auth/claim`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) })) as Promise<Response>;

describe("the repository and the secret, worked out", () => {
  it("reads a GitHub remote, and nothing else", () => {
    expect(repoOfRemote("https://github.com/acme/site.git\n")).toBe("acme/site");
    expect(repoOfRemote("git@github.com:acme/site")).toBe("acme/site");
    expect(repoOfRemote("https://gitlab.com/acme/site.git")).toBeNull();
  });
  it("names the repository only where a way in to GitHub is set", () => {
    expect(deployRepo({ VERCEL_GIT_REPO_OWNER: "acme", VERCEL_GIT_REPO_SLUG: "site" })).toBeUndefined();
    expect(deployRepo({ OUTBOARD_GITHUB_TOKEN: TOKEN, VERCEL_GIT_REPO_OWNER: "acme", VERCEL_GIT_REPO_SLUG: "site" })).toBe("acme/site");
    expect(deployRepo({ OUTBOARD_GITHUB_TOKEN: TOKEN, VERCEL_GIT_PROVIDER: "gitlab", VERCEL_GIT_REPO_OWNER: "acme", VERCEL_GIT_REPO_SLUG: "site" })).toBeUndefined();
    expect(deployRepo({ OUTBOARD_GITHUB_TOKEN: TOKEN }, "acme/built")).toBe("acme/built");
    expect(deployRepo({}, "acme/built")).toBeUndefined();
    expect(deployRepo({ OUTBOARD_GITHUB_REPO: "acme/named", OUTBOARD_GITHUB_TOKEN: TOKEN, VERCEL_GIT_REPO_OWNER: "x", VERCEL_GIT_REPO_SLUG: "y" }, "acme/built")).toBe("acme/named");
  });
  it("makes one steady key from the token, never the token itself", async () => {
    const a = await derivedSecret({ OUTBOARD_GITHUB_TOKEN: TOKEN });
    expect(a).toBe(await derivedSecret({ OUTBOARD_GITHUB_TOKEN: TOKEN }));
    expect(a!.length).toBeGreaterThanOrEqual(32);
    expect(a).not.toContain(TOKEN);
    expect(await derivedSecret({ OUTBOARD_GITHUB_TOKEN: `${TOKEN}x` })).not.toBe(a);
    expect(await derivedSecret({})).toBeNull();
  });
});

describe("claiming a site nobody can sign in to yet", () => {
  it("offers setup on the sign-in page only while there is no one", async () => {
    const { outboard } = fresh();
    const page = await (await outboard.handle(new Request(`${LIVE}/outboard`)))!.text();
    expect(page).toContain("Set up Outboard");
    expect(page).not.toContain(TOKEN);
    const { outboard: peopled } = testOutboard({ dev: false, setupCode: TOKEN });
    expect(await (await peopled.handle(new Request(`${LIVE}/outboard`)))!.text()).not.toContain("Set up Outboard");
    const { outboard: closed } = testOutboard({ store: fresh().store, dev: false, setupCode: null });
    expect(await (await closed.handle(new Request(`${LIVE}/outboard`)))!.text()).not.toContain("Set up Outboard");
  });

  it("refuses a wrong token and writes nothing", async () => {
    const { outboard, store } = fresh();
    const res = await post(outboard, { name: "Mallory", email: "m@example.com", code: "github_pat_wrong" });
    expect(res.status).toBe(403);
    expect(JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/users.json"))!)).users).toEqual([]);
  });

  it("makes the first person the admin, names the site's address, and signs them in", async () => {
    const { outboard, store } = fresh();
    const res = await post(outboard, { name: "Dana  Reyes", email: "Dana.Reyes@Example.com", code: ` ${TOKEN} ` });
    expect(res.status).toBe(200);
    const { then } = (await res.json()) as { then: string };
    expect(then.startsWith("/outboard/auth/callback?token=")).toBe(true);
    const users = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/users.json"))!)).users;
    expect(users).toEqual([{ email: "dana.reyes@example.com", name: "Dana Reyes", handle: "dana-reyes", role: "admin" }]);
    expect(JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/outboard.json"))!)).site.url).toBe(LIVE);
    // The link's page: Continue as them, then the passkey offer.
    const page = await (await outboard.handle(new Request(`${LIVE}${then}`)))!.text();
    expect(page).toContain("Continue as Dana Reyes");
    // And the door is shut behind them, even with the token.
    const again = await post(outboard, { name: "Mallory", email: "m@example.com", code: TOKEN });
    expect(again.status).toBe(409);
    expect(await (await outboard.handle(new Request(`${LIVE}/outboard`)))!.text()).not.toContain("Set up Outboard");
  });

  it("keeps an address outboard.json already names", async () => {
    const { outboard, store } = fresh({ ...CONFIG, site: { name: "Test Site", url: "https://www.example.com" } });
    const res = await post(outboard, { name: "Dana", email: "dana@example.com", code: TOKEN }, "https://www.example.com");
    expect(res.status).toBe(200);
    expect(JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/outboard.json"))!)).site.url).toBe("https://www.example.com");
  });

  it("refuses another site's page asking", async () => {
    const { outboard } = fresh();
    const res = (await outboard.handle(new Request(`${LIVE}/outboard/api/auth/claim`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: JSON.stringify({ name: "M", email: "m@example.com", code: TOKEN }) })))!;
    expect(res.status).toBe(403);
  });

  it("is closed where no setup code stands", async () => {
    const { outboard } = testOutboard({ store: fresh().store, dev: false });
    expect((await client(outboard).json("POST", "/outboard/api/auth/claim", { name: "M", email: "m@example.com", code: TOKEN })).status).toBe(409);
  });
});

describe("a deployment with no token yet", () => {
  it("says the one step left, with the repository and where to make the token", async () => {
    const before = { ...process.env };
    process.env.VERCEL = "1";
    process.env.VERCEL_GIT_REPO_OWNER = "acme";
    process.env.VERCEL_GIT_REPO_SLUG = "site";
    delete process.env.OUTBOARD_GITHUB_TOKEN;
    delete process.env.OUTBOARD_GITHUB_REPO;
    try {
      const { createOutboard } = await import("../src/server/index.js");
      // Nowhere that is a git checkout: as on a host.
      const { mkdtempSync } = await import("node:fs");
      const { tmpdir } = await import("node:os");
      const cwd = process.cwd();
      process.chdir(mkdtempSync(`${tmpdir()}/outboard-none-`));
      try {
        const outboard = createOutboard({ mailer: null, tagger: null });
        const res = (await outboard.handle(new Request(`${LIVE}/outboard`)))!;
        expect(res.status).toBe(503);
        const page = await res.text();
        expect(page).toContain("One step left");
        expect(page).toContain("acme/site");
        expect(page).toContain("https://github.com/settings/personal-access-tokens/new?");
        expect(page).toContain("Environment Variables");
        const api = (await outboard.handle(new Request(`${LIVE}/outboard/api/session`)))!;
        expect(api.status).toBe(503);
      } finally {
        process.chdir(cwd);
      }
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
      Object.assign(process.env, before);
    }
  });
});
