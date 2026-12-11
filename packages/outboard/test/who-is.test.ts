// A site's own pages gated by Outboard's sign-in and roles.

import { describe, expect, it } from "vitest";
import { signInPath } from "../src/next/index.js";
import { ORIGIN, signIn, testOutboard } from "./helpers.js";

const asked = (cookie: string) => new Request(`${ORIGIN}/team`, { headers: cookie ? { cookie } : {} });

describe("whoIs", () => {
  it("names who is signed in, with what their role allows, and no one else", async () => {
    const { outboard } = testOutboard();
    expect(await outboard.whoIs(asked(""))).toBeNull();
    expect(await outboard.whoIs(asked("outboard_session=forged.token"))).toBeNull();
    const admin = await signIn(outboard, "cobie@example.com");
    expect(await outboard.whoIs(asked(admin.cookie))).toEqual({ handle: "cobie", name: "Cobie Moss", email: "cobie@example.com", role: "admin", can: { edit: true, publish: true, manage: true } });
    const commenter = await signIn(outboard, "bo@example.com");
    expect(await outboard.whoIs(asked(commenter.cookie))).toMatchObject({ handle: "bo", role: "commenter", can: { edit: false, publish: false, manage: false } });
  });

  it("sends someone to sign in and back, only ever to a path on the site", () => {
    const { outboard } = testOutboard();
    expect(outboard.signInPath("/team")).toBe("/outboard?next=%2Fteam");
    expect(outboard.signInPath("https://evil.example/")).toBe("/outboard?next=%2F");
    expect(signInPath("/team")).toBe("/outboard?next=%2Fteam");
    expect(signInPath("//evil.example", { basePath: "/outboard/" })).toBe("/outboard?next=%2F");
  });
});
