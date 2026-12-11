// `outboard init`: Outboard set up in someone else's repository.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { initOutboard } from "../src/node/init.js";
import { normalizeConfig, normalizeUsers } from "../src/server/config.js";

function repo(): string {
  const dir = mkdtempSync(join(tmpdir(), "outboard-init-"));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Mira Okafor"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "mira@example.org"], { cwd: dir });
  mkdirSync(join(dir, "public"));
  writeFileSync(join(dir, "public/index.html"), "<html><head><title>Okafor Ceramics | Home</title></head><body><h1>Pots</h1></body></html>");
  return dir;
}

describe("initOutboard", () => {
  it("writes outboard.json and users.json from the site and the person, ignores the secret, and commits", async () => {
    const dir = repo();
    const result = await initOutboard({ cwd: dir, email: "Mira@Example.org", dir: "public" });
    expect(result).toMatchObject({ site: "Okafor Ceramics", committed: true, files: ["outboard/outboard.json", "outboard/users.json", "AGENTS.md", ".gitignore"] });
    const config = JSON.parse(readFileSync(join(dir, "outboard/outboard.json"), "utf8"));
    expect(config.site).toEqual({ name: "Okafor Ceramics", url: "http://localhost:4400" });
    // The site's rules go where every agent reads them; the agent's own box is left for its role.
    expect(config.agents[0].context).toBe("");
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toMatch(/^# Okafor Ceramics\n\nYou edit Okafor Ceramics: the files in public, with no corpus/);
    // Where Outboard's files are, and that writes go through Outboard.
    expect(readFileSync(join(dir, "AGENTS.md"), "utf8")).toContain("## Outboard\n\n`outboard/` holds Outboard's files");
    expect(JSON.parse(readFileSync(join(dir, "outboard/users.json"), "utf8")).users).toEqual([{ email: "mira@example.org", name: "Mira Okafor", handle: "mira", role: "admin" }]);
    expect(readFileSync(join(dir, ".gitignore"), "utf8")).toContain(".outboard/");
    expect(execFileSync("git", ["log", "--format=%s %an"], { cwd: dir, encoding: "utf8" }).trim()).toBe("Outboard: set up for Okafor Ceramics Mira Okafor");
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).trim()).toBe("?? public/");
  });

  it("keeps a repository's own AGENTS.md or CLAUDE.md", async () => {
    const dir = repo();
    writeFileSync(join(dir, "CLAUDE.md"), "# House rules\n");
    const result = await initOutboard({ cwd: dir, email: "mira@example.org", commit: false });
    expect(result.files).not.toContain("AGENTS.md");
    expect(existsSync(join(dir, "AGENTS.md"))).toBe(false);
  });

  it("gives a person named like the agent a handle of their own, so they can sign in", async () => {
    const users = (dir: string) => JSON.parse(readFileSync(join(dir, "outboard/users.json"), "utf8")).users;
    const asServer = (dir: string) => normalizeUsers(JSON.parse(readFileSync(join(dir, "outboard/users.json"), "utf8")), normalizeConfig(JSON.parse(readFileSync(join(dir, "outboard/outboard.json"), "utf8"))).agents);
    // The first word of the name is the agent's id: the email's name stands in.
    const a = repo();
    execFileSync("git", ["config", "user.name", "Claude Dupont"], { cwd: a });
    await initOutboard({ cwd: a, email: "c.dupont@example.org", commit: false });
    expect(users(a)).toEqual([{ email: "c.dupont@example.org", name: "Claude Dupont", handle: "cdupont", role: "admin" }]);
    expect(asServer(a).map((u) => u.handle)).toEqual(["cdupont"]);
    // The email's name is the agent's id too: a number after it.
    const b = repo();
    await initOutboard({ cwd: b, email: "claude@example.org", name: "Claude", commit: false });
    expect(users(b)[0].handle).toBe("claude2");
    expect(asServer(b).map((u) => u.email)).toEqual(["claude@example.org"]);
  });

  it("never overwrites, and needs git and an email", async () => {
    const dir = repo();
    await initOutboard({ cwd: dir, email: "mira@example.org", commit: false });
    expect(existsSync(join(dir, "outboard/outboard.json"))).toBe(true);
    await expect(initOutboard({ cwd: dir, email: "mira@example.org" })).rejects.toThrow(/already exists/);
    await expect(initOutboard({ cwd: dir, email: "nope" })).rejects.toThrow(/--email/);
    await expect(initOutboard({ cwd: mkdtempSync(join(tmpdir(), "outboard-nogit-")), email: "a@b.co" })).rejects.toThrow(/git init/);
  });
});
