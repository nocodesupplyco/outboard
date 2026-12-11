import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";

const FIXTURE = fileURLToPath(new URL("../../../../fixtures/corpus", import.meta.url));

let tmp: string | null = null;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = null;
});

function capture() {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
}

describe("outboard-data validate CLI", () => {
  it("passes the fixture corpus", () => {
    const { lines, log } = capture();
    const code = runCli(["validate", FIXTURE, "--now", "2026-08-09"], log);
    expect(code).toBe(0);
    expect(lines.at(-1)).toMatch(/^✓ corpus valid/);
  });

  it("fails with clear messages on a broken corpus", () => {
    tmp = mkdtempSync(join(tmpdir(), "outboard-broken-"));
    writeFileSync(join(tmp, "corpus.config.json"), "{ not json");
    mkdirSync(join(tmp, "pages", "home"), { recursive: true });
    writeFileSync(
      join(tmp, "pages", "home", "content.json"),
      JSON.stringify({
        $schema: "corpus/content/v0.1",
        id: "page.home",
        meta: { title: "Home", intent: "banana", canonicalUrl: "/" },
        blocks: [],
      }),
    );

    const { lines, log } = capture();
    const code = runCli(["validate", tmp, "--now", "2026-08-09"], log);
    expect(code).toBe(1);
    const output = lines.join("\n");
    expect(output).toContain("schema/parse");
    expect(output).toContain("corpus.config.json");
    expect(output).toContain("pages/home/content.json");
    expect(output).toMatch(/✖ \d+ errors?/);
  });

  it("rejects unknown arguments and missing directories", () => {
    const { log } = capture();
    expect(runCli(["validate", "/definitely/not/a/dir"], log)).toBe(1);
    expect(runCli(["frobnicate"], log)).toBe(1);
    expect(runCli([], log)).toBe(0); // usage help
  });

  it("--now controls expiry validation deterministically", () => {
    const { lines, log } = capture();
    const code = runCli(["validate", FIXTURE, "--now", "2027-06-01"], log);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("claims/expired-ref");
  });
});
