// Signed out is signed out: a session that no longer signs in drops
// the cookie the loader reads, and a repository Outboard can't read says so,
// instead of signing everyone out and sending no sign-in link in silence.

import { describe, expect, it } from "vitest";
import { memoryStore, type RepoStore } from "../src/server/store.js";

import { CONFIG, ORIGIN, signIn, testOutboard, USERS } from "./helpers.js";

function setup(store?: RepoStore) {
  const files = { "outboard/users.json": JSON.stringify(USERS), "outboard/outboard.json": JSON.stringify(CONFIG) };
  return testOutboard({ store: store ?? memoryStore({ files }) }).outboard;
}

describe("a session that no longer signs in", () => {
  it("is answered 401 with both cookies cleared", async () => {
    const outboard = setup();
    const res = (await outboard.handle(new Request(`${ORIGIN}/outboard/api/session`, { headers: { cookie: "outboard_session=not.valid; outboard_on=1" } })))!;
    expect(res.status).toBe(401);
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => /^outboard_on=;.*Max-Age=0/.test(c))).toBe(true);
    expect(cookies.some((c) => /^outboard_session=;.*Max-Age=0/.test(c))).toBe(true);
  });

  it("clears nothing for a visitor who never signed in", async () => {
    const res = (await setup().handle(new Request(`${ORIGIN}/outboard/api/session`)))!;
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("still signs in a person who has one", async () => {
    const cobie = await signIn(setup(), "cobie@example.com");
    expect((await cobie.json("GET", "/outboard/api/session")).status).toBe(200);
  });
});

describe("a repository Outboard can't read", () => {
  const broken = (): RepoStore => {
    const memory = memoryStore({ files: {} });
    return { ...memory, read: async () => { throw new Error("GitHub 401 on GET /git/ref/heads/main: Bad credentials"); } } as RepoStore;
  };

  it("says so on the sign-in page and when a link is asked for", async () => {
    const outboard = setup(broken());
    const page = (await outboard.handle(new Request(`${ORIGIN}/outboard`)))!;
    expect(page.status).toBe(503);
    expect(await page.text()).toContain("can’t reach the site’s repository");
    const start = (await outboard.handle(new Request(`${ORIGIN}/outboard/api/auth/start`, { method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN }, body: JSON.stringify({ email: "cobie@example.com" }) })))!;
    expect(start.status).toBe(503);
    // Never the secret's reason, only that it can't.
    expect(JSON.stringify(await start.json())).not.toContain("Bad credentials");
  });
});
