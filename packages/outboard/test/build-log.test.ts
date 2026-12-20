import { describe, expect, it } from "vitest";
import { cloudflareBuild, cloudflareBuildLog, errorLines } from "../src/server/build-log.js";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
const BUILD = "11111111-2222-4333-8444-555555555555";
const DETAILS = `https://dash.cloudflare.com/${ACCOUNT}/workers/services/view/site/production/builds/${BUILD}`;

describe("a failed build's log", () => {
  it("finds the account and build in a Workers Builds check's link, and in nothing else", () => {
    expect(cloudflareBuild(DETAILS)).toEqual({ account: ACCOUNT, build: BUILD });
    expect(cloudflareBuild(`http://dash.cloudflare.com/${ACCOUNT}/workers/services/view/site/production/builds/${BUILD}`)).toBeNull();
    expect(cloudflareBuild(`https://dash.cloudflare.com.evil.example/${ACCOUNT}/workers/services/view/site/production/builds/${BUILD}`)).toBeNull();
    expect(cloudflareBuild(`https://dash.cloudflare.com/${ACCOUNT}/workers/services/view/site/production/builds/../../../../user/tokens`)).toBeNull();
    expect(cloudflareBuild("https://github.com/acme/site/actions/runs/1")).toBeNull();
    expect(cloudflareBuild("not a url")).toBeNull();
  });

  it("keeps the lines from the first error on, and the end of a long log", () => {
    const install = Array.from({ length: 200 }, (_, i) => `added package ${i}`);
    const text = errorLines([...install, "building…", "\u001b[31m[ERROR]\u001b[0m Could not resolve \"./missing\"", "    src/pages/index.astro:3:20", "Failed: build command exited with code: 1"]);
    expect(text).toContain('[ERROR] Could not resolve "./missing"');
    expect(text).toContain("src/pages/index.astro:3:20");
    expect(text).not.toContain("added package 3\n");
    expect(text).not.toContain("\u001b");
    // No line names an error: the last lines stand.
    expect(errorLines([...install, "stopped"]).split("\n").at(-1)).toBe("stopped");
    expect(errorLines(Array.from({ length: 400 }, () => "error ".repeat(40))).length).toBeLessThanOrEqual(3001);
    expect(errorLines([])).toBe("");
  });

  it("reads a log through its pages, and gives up quietly", async () => {
    const asked: string[] = [];
    const pages = (async (input: RequestInfo | URL) => {
      const url = String(input);
      asked.push(url);
      return url.includes("cursor=") ? Response.json({ result: { lines: [[2, "error: second page"]], truncated: false } }) : Response.json({ result: { lines: [[1, "first page"]], cursor: "c 1", truncated: true } });
    }) as typeof fetch;
    expect(await cloudflareBuildLog(DETAILS, "t", pages)).toBe("first page\nerror: second page");
    expect(asked[1]).toMatch(/\/logs\?cursor=c%201$/);
    // A token that can't read builds, a host that's down, an empty log.
    expect(await cloudflareBuildLog(DETAILS, "t", (async () => Response.json({ success: false, errors: [{ message: "Invalid token" }] }, { status: 403 })) as typeof fetch)).toBeNull();
    expect(await cloudflareBuildLog(DETAILS, "t", (async () => Promise.reject(new Error("down"))) as typeof fetch)).toBeNull();
    expect(await cloudflareBuildLog(DETAILS, "t", (async () => Response.json({ result: { lines: [] } })) as typeof fetch)).toBeNull();
    let calls = 0;
    expect(await cloudflareBuildLog("https://example.com/builds/1", "t", (async () => (calls++, Response.json({}))) as typeof fetch)).toBeNull();
    expect(calls).toBe(0);
  });
});
