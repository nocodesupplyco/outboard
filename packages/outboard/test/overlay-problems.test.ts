// @vitest-environment jsdom
// Page problems: what went wrong on the page load a comment was made
// on, kept for the agent, with secrets taken out on both sides.

import { describe, expect, it } from "vitest";
import { consoleLine, pageProblems } from "../src/overlay/problems.js";
import { cleanProblems, redactText, redactUrl } from "../src/server/problems.js";

describe("redaction", () => {
  it("takes secrets out of a URL's query and drops its user, password and fragment", () => {
    expect(redactUrl("https://u:p@api.example.com/v1/items?id=42&token=abc&page=2#frag")).toBe("https://api.example.com/v1/items?id=42&token=[redacted]&page=2");
    expect(redactUrl("https://x.test/a?access_token=1&X-Amz-Signature=ff&sig=zz")).toBe("https://x.test/a?access_token=[redacted]&X-Amz-Signature=[redacted]&sig=[redacted]");
    // A value that looks like a key, whatever its name.
    expect(redactUrl("https://x.test/a?q=aB3dE5gH7jK9mN1pQ3sT5vW7yZ")).toBe("https://x.test/a?q=[redacted]");
    // Words and slugs stay.
    expect(redactUrl("https://x.test/blog?tag=pricing-for-enterprise-teams&author=sam")).toBe("https://x.test/blog?tag=pricing-for-enterprise-teams&author=sam");
    expect(redactUrl("data:image/png;base64,AAAA")).toBe("data:…");
  });

  it("takes tokens, keys, secret pairs and emails out of text", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    expect(redactText(`Bad token ${jwt}`)).toBe("Bad token [redacted]");
    expect(redactText("Authorization: Bearer abcdef123456")).not.toContain("abcdef123456");
    expect(redactText("fetch with Bearer abcdef123456")).toBe("fetch with Bearer [redacted]");
    expect(redactText("using sk-ant-api03-abcdefghijklmnopqrstuv and ghp_abcdefghijklmnopqrstuvwx")).toBe("using [redacted] and [redacted]");
    expect(redactText('{"apiKey": "zzz", "name": "Pro"}')).toBe('{"apiKey": "[redacted]", "name": "Pro"}');
    expect(redactText("password=hunter2 user=sam")).toBe("password=[redacted] user=sam");
    expect(redactText("GET https://x.test/a?token=abc failed")).toBe("GET https://x.test/a?token=[redacted] failed");
    expect(redactText("No account for sam@example.com")).toBe("No account for [email]");
    // An error's short code is not OAuth's.
    expect(redactText("failed with code: 500")).toBe("failed with code: 500");
    expect(redactText("TypeError: Cannot read properties of undefined (reading 'price')")).toBe("TypeError: Cannot read properties of undefined (reading 'price')");
  });

  it("the server keeps known kinds only, short, and cleans them again", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ kind: "console", text: `n${i}` }));
    expect(cleanProblems(many)).toHaveLength(20);
    expect(cleanProblems([{ kind: "nope", text: "x" }, { kind: "error" }, "x"])).toBeUndefined();
    expect(cleanProblems([{ kind: "request", text: "https://x.test/a?token=abc", status: 404, type: "fetch", count: 3, extra: 1 }])).toEqual([{ kind: "request", text: "https://x.test/a?token=[redacted]", status: 404, type: "fetch", count: 3 }]);
    const [long] = cleanProblems([{ kind: "error", text: "x".repeat(2000), stack: "y ".repeat(2000) }])!;
    expect(long!.text.length).toBeLessThanOrEqual(500);
    expect(long!.stack!.length).toBeLessThanOrEqual(800);
  });
});

describe("pageProblems", () => {
  it("formats console.error's arguments as the console prints them", () => {
    expect(consoleLine(["Warning: %s is missing a key %d", "List", 3])).toBe("Warning: List is missing a key 3");
    expect(consoleLine(["%cstyled", "color: red", "after"])).toBe("styled after");
    expect(consoleLine([new TypeError("boom"), { a: 1 }])).toBe('TypeError: boom {"a":1}');
  });

  it("reads what the loader kept, leaves Outboard's own out, and counts repeats", () => {
    const w = window as Window & { __outboardProblems?: unknown[] };
    const img = document.createElement("img");
    img.src = "https://cdn.test/hero.png?sig=abc";
    const script = document.createElement("script");
    script.src = "http://localhost:3000/app.js";
    const ownScript = document.createElement("script");
    ownScript.src = `${location.origin}/outboard/overlay.js`;
    const err = new Error("price is undefined");
    w.__outboardProblems = [
      new ErrorEvent("error", { message: "Uncaught Error: price is undefined", filename: `${location.origin}/pricing.js`, lineno: 3, colno: 9, error: err }),
      new ErrorEvent("error", { message: "Uncaught Error: price is undefined", filename: `${location.origin}/pricing.js`, lineno: 3, colno: 9, error: err }),
      new ErrorEvent("error", { message: "Outboard broke", filename: `${location.origin}/outboard/overlay.js` }),
      ["Failed to load plan for", "sam@example.com"],
      ["[outboard] its own warning"],
      Object.assign(new Event("error"), {}),
    ];
    // Events whose target is an element: fire them so `target` is set.
    const kept = w.__outboardProblems;
    for (const el of [img, script, ownScript]) {
      el.addEventListener("error", (e) => kept.push(e), { once: true });
      el.dispatchEvent(new Event("error"));
    }
    const problems = pageProblems(window, "/outboard")!;
    expect(problems).toEqual([
      { kind: "error", text: "Uncaught Error: price is undefined", stack: expect.stringContaining("price is undefined"), count: 2 },
      { kind: "console", text: "Failed to load plan for [email]" },
      { kind: "image", text: "https://cdn.test/hero.png?sig=[redacted]" },
      { kind: "request", text: "http://localhost:3000/app.js", status: 0, type: "script" },
    ]);
    delete w.__outboardProblems;
  });

  it("is nothing when nothing went wrong", () => {
    expect(pageProblems(window, "/outboard")).toBeUndefined();
  });
});
