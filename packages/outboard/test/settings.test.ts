import { describe, expect, it } from "vitest";
import { DEFAULT_PROMPTS, normalizeConfig, patchConfig } from "../src/server/config.js";
import { signIn, testOutboard } from "./helpers.js";
import type { EditableSettings } from "../src/server/types.js";

describe("settings in outboard.json", () => {
  it("patches agents and prompts, keeping what Settings doesn't edit", () => {
    const raw = { $schema: "outboard/v0.1", site: { name: "S", url: "" }, roles: { admin: { label: "Admin" } }, agents: [{ id: "claude", name: "Claude", context: "x", skills: ["seo"], runtime: "session" }] };
    const r = patchConfig(raw, { agents: [{ id: "claude", name: "Claude", context: "y" }, { id: "copy-editor", name: "Copy Editor", context: "Words only." }], prompts: { qa: "Only typos." } }, ["cobie"]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.raw.roles).toEqual(raw.roles);
    expect(r.raw.agents).toEqual([
      { id: "claude", name: "Claude", context: "y", skills: ["seo"], runtime: "session" },
      { skills: [], id: "copy-editor", name: "Copy Editor", context: "Words only." },
    ]);
    expect(normalizeConfig(r.raw).prompts).toEqual({ qa: "Only typos." });
    // The default again, or nothing, drops the key.
    const back = patchConfig(r.raw, { prompts: { qa: DEFAULT_PROMPTS.qa } }, []);
    expect(back.ok && "prompts" in back.raw).toBe(false);
  });

  it("refuses agents that would break mentions", () => {
    const base = { agents: [{ id: "claude", name: "Claude", context: "" }] };
    expect(patchConfig(base, { agents: [] }, []).ok).toBe(false);
    expect(patchConfig(base, { agents: [{ id: "Bad Handle", name: "x" }] }, []).ok).toBe(false);
    expect(patchConfig(base, { agents: [{ id: "cobie", name: "x" }] }, ["cobie"]).ok).toBe(false);
    expect(patchConfig(base, { agents: [{ id: "a", name: "A" }, { id: "a", name: "B" }] }, []).ok).toBe(false);
    expect(patchConfig(base, { agents: [{ id: "a", name: "" }] }, []).ok).toBe(false);
    expect(patchConfig(base, { prompts: { nope: "x" } }, []).ok).toBe(false);
  });

  it("reads for anyone signed in, saves for a role that manages, one commit as them", async () => {
    const { outboard, store } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    const read = await bo.json<EditableSettings>("GET", "/outboard/api/settings");
    expect(read.status).toBe(200);
    expect(read.body.agents.map((a) => a.id)).toEqual(["claude"]);
    expect(read.body.prompts.qa).toEqual({ value: DEFAULT_PROMPTS.qa, default: DEFAULT_PROMPTS.qa, custom: false });
    expect((await bo.json("PUT", "/outboard/api/settings", { prompts: { qa: "x" } })).status).toBe(403);

    const cobie = await signIn(outboard, "cobie@example.com");
    const agents = [...read.body.agents, { id: "copy", name: "Copy Editor", context: "Words only.", skills: [] }];
    const saved = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { agents, prompts: { tagging: "Tag by team." } });
    expect(saved.status).toBe(200);
    expect(saved.body.agents.map((a) => a.id)).toEqual(["claude", "copy"]);
    expect(saved.body.prompts.tagging).toMatchObject({ value: "Tag by team.", custom: true });
    const file = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/outboard.json"))!));
    expect(file.agents[1]).toMatchObject({ id: "copy", name: "Copy Editor" });
    expect(file.site.name).toBe("Test Site");
    // The mention list reads the session's agents.
    const session = await cobie.json("GET", "/outboard/api/session");
    expect(session.body.agents.map((a: { id: string }) => a.id)).toEqual(["claude", "copy"]);
    const bad = await cobie.json("PUT", "/outboard/api/settings", { agents: [{ id: "ana", name: "Ana" }] });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain("person");
  });

  it("keeps the QA sheet's description beside QA's prompt, naming no agent", async () => {
    expect(DEFAULT_PROMPTS.qaDescription).not.toMatch(/Claude/);
    const { outboard } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    expect((await cobie.json("GET", "/outboard/api/session")).body.qaDescription).toBe(DEFAULT_PROMPTS.qaDescription);
    const saved = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { prompts: { qaDescription: "Looks for typos only." } });
    expect(saved.body.prompts.qaDescription).toMatchObject({ value: "Looks for typos only.", custom: true });
    expect((await cobie.json("GET", "/outboard/api/session")).body.qaDescription).toBe("Looks for typos only.");
  });
});

describe("people from Settings", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

  it("lets an admin add, change and remove people, never the last admin", async () => {
    const { outboard, store } = testOutboard();
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("GET", "/outboard/api/users")).status).toBe(403);
    const cobie = await signIn(outboard, "cobie@example.com");
    const { body } = await cobie.json<{ users: { email: string; handle: string; name: string; role: string }[] }>("GET", "/outboard/api/users");
    expect(body.users.map((u) => u.handle)).toEqual(["cobie", "ana", "bo"]);
    const next = [...body.users.filter((u) => u.handle !== "bo").map((u) => (u.handle === "ana" ? { ...u, role: "admin" } : u)), { email: "Mo@Example.com", handle: "mo", name: "Mo", role: "editor" }];
    const saved = await cobie.json("PUT", "/outboard/api/users", { users: next });
    expect(saved.status).toBe(200);
    const file = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/users.json"))!));
    expect(file.users.map((u: { handle: string; role: string; email: string }) => `${u.handle}:${u.role}:${u.email}`)).toEqual(["cobie:admin:cobie@example.com", "ana:admin:ana@example.com", "mo:editor:mo@example.com"]);
    // Bo is gone: signed out.
    const session = await cobie.json("GET", "/outboard/api/session");
    expect(session.body.users.map((u: { handle: string }) => u.handle)).toEqual(["cobie", "ana", "mo"]);
    const noAdmin = await cobie.json("PUT", "/outboard/api/users", { users: next.map((u) => ({ ...u, role: "editor" })) });
    expect(noAdmin.status).toBe(400);
    expect((await cobie.json("PUT", "/outboard/api/users", { users: [...next, { email: "x@example.com", handle: "claude", name: "X", role: "editor" }] })).status).toBe(400);
  });

  it("saves my own name and picture, one file per picture, the old one removed", async () => {
    const { outboard, store } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    const first = await bo.json("PUT", "/outboard/api/me", { name: "Bo Lee-Park", avatar: `data:image/png;base64,${PNG}` });
    expect(first.status).toBe(200);
    expect(first.body.user.name).toBe("Bo Lee-Park");
    const pic = first.body.user.avatar as string;
    expect(pic).toMatch(/^bo-[0-9a-f]{8}\.png$/);
    expect(await store.read("main", `outboard/avatars/${pic}`)).not.toBeNull();
    const served = await bo.call("GET", `/outboard/api/avatars/${pic}`);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    const removed = await bo.json("PUT", "/outboard/api/me", { avatar: null });
    expect(removed.body.user.avatar).toBeUndefined();
    expect(await store.read("main", `outboard/avatars/${pic}`)).toBeNull();
    expect((await bo.json("PUT", "/outboard/api/me", { name: "" })).status).toBe(400);
  });
});

describe("my notifications follow me", () => {
  it("saves the kinds I turn off to my users.json entry, and leaves them out of my notifications", async () => {
    const { outboard, store } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    const off = await bo.json("PUT", "/outboard/api/me", { muted: ["done", "mention", "done"] });
    expect(off.status).toBe(200);
    expect(off.body.user.muted).toEqual(["mention", "done"]);
    const file = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/users.json"))!));
    expect(file.users.find((u: { handle: string }) => u.handle === "bo").muted).toEqual(["mention", "done"]);
    expect((await bo.json("GET", "/outboard/api/session")).body.user.muted).toEqual(["mention", "done"]);
    expect((await bo.json("PUT", "/outboard/api/me", { muted: ["everything"] })).status).toBe(400);
    const on = await bo.json("PUT", "/outboard/api/me", { muted: [] });
    expect(on.body.user.muted).toBeUndefined();
    const after = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/users.json"))!));
    expect("muted" in after.users.find((u: { handle: string }) => u.handle === "bo")).toBe(false);
  });
});

describe("my theme follows me", () => {
  it("saves the theme I pick and its settings to my users.json entry, and gives them back with the session", async () => {
    const { outboard, store } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    const picked = await bo.json("PUT", "/outboard/api/me", { theme: "dial", themeSettings: { dial: { placement: "free" }, rail: { edge: "right", "bad key!": "x", length: 7 }, "Not A Theme": { a: "b" } } });
    expect(picked.status).toBe(200);
    expect(picked.body.user.theme).toBe("dial");
    expect(picked.body.user.themeSettings).toEqual({ dial: { placement: "free" }, rail: { edge: "right" } });
    const mine = () => store.read("main", "outboard/users.json").then((b) => JSON.parse(new TextDecoder().decode(b!)).users.find((u: { handle: string }) => u.handle === "bo"));
    expect((await mine()).theme).toBe("dial");
    const session = (await bo.json("GET", "/outboard/api/session")).body;
    expect(session.user.theme).toBe("dial");
    expect(session.user.themeSettings.rail).toEqual({ edge: "right" });
    // Nobody else's entry, and not the site's own theme.
    const al = await signIn(outboard, "cobie@example.com");
    expect((await al.json("GET", "/outboard/api/session")).body.user.theme).toBeUndefined();
    expect(session.theme?.name).toBeUndefined();
    expect((await bo.json("PUT", "/outboard/api/me", { theme: "Not a name" })).status).toBe(400);
    // Back to the site's.
    const back = await bo.json("PUT", "/outboard/api/me", { theme: null, themeSettings: {} });
    expect(back.body.user.theme).toBeUndefined();
    expect("theme" in (await mine())).toBe(false);
    expect("themeSettings" in (await mine())).toBe(false);
  });
});

describe("the same picture twice", () => {
  it("commits nothing the second time", async () => {
    const { outboard } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const a = await bo.json("PUT", "/outboard/api/me", { avatar: png });
    const b = await bo.json("PUT", "/outboard/api/me", { avatar: png });
    expect(b.status).toBe(200);
    expect(b.body.user.avatar).toBe(a.body.user.avatar);
  });
});

describe("an agent's face", () => {
  const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

  it("keeps one of Outboard's beings, or its own picture, and refuses anything else", () => {
    const base = { agents: [{ id: "claude", name: "Claude", context: "", skills: [], avatar: "cat" }] };
    const kept = patchConfig(base, { agents: [{ id: "claude", name: "Claude" }] }, []);
    expect(kept.ok && (kept.raw.agents as { avatar?: string }[])[0]!.avatar).toBe("cat");
    const cleared = patchConfig(base, { agents: [{ id: "claude", name: "Claude", avatar: "" }] }, []);
    expect(cleared.ok && (cleared.raw.agents as { avatar?: string }[])[0]!.avatar).toBeUndefined();
    expect(patchConfig(base, { agents: [{ id: "claude", name: "Claude", avatar: "unicorn" }] }, []).ok).toBe(false);
    // Another agent's picture isn't this one's.
    expect(patchConfig(base, { agents: [{ id: "claude", name: "Claude", avatar: "copy-0123abcd.webp" }] }, []).ok).toBe(false);
    expect(normalizeConfig({ agents: [{ id: "claude", name: "Claude", avatar: "unicorn" }] }).agents[0]!.avatar).toBeUndefined();
    expect(normalizeConfig(base).agents[0]!.avatar).toBe("cat");
  });

  it("saves a picture beside people's, shows it in the session, and removes it when it's replaced", async () => {
    const { outboard, store } = testOutboard();
    const cobie = await signIn(outboard, "cobie@example.com");
    const withPic = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { agents: [{ id: "claude", name: "Claude", context: "", avatar: PNG }] });
    expect(withPic.status).toBe(200);
    const pic = withPic.body.agents[0]!.avatar!;
    expect(pic).toMatch(/^claude-[0-9a-f]{8}\.png$/);
    expect(await store.read("main", `outboard/avatars/${pic}`)).not.toBeNull();
    expect((await cobie.call("GET", `/outboard/api/avatars/${pic}`)).status).toBe(200);
    const session = await cobie.json("GET", "/outboard/api/session");
    expect(session.body.agents[0]).toMatchObject({ id: "claude", avatar: pic });

    const icon = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { agents: [{ id: "claude", name: "Claude", context: "", avatar: "panda" }] });
    expect(icon.body.agents[0]!.avatar).toBe("panda");
    expect(await store.read("main", `outboard/avatars/${pic}`)).toBeNull();
  });
});

describe("the theme from Settings", () => {
  it("writes only what differs from Outboard's own, keeps the fonts as written, and refuses fonts and bad values", () => {
    const raw = { site: { name: "S" }, theme: { font: { primary: "Inter, sans-serif" }, radius: { base: "6px" } } };
    const r = patchConfig(raw, { theme: { color: { hue: 250, saturation: 1, light: "#f0eee6", scheme: "dark" }, radius: { base: "4px" }, space: { unit: "4px" } } }, []);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.raw.theme).toEqual({ color: { hue: 250, scheme: "dark" }, space: { unit: "4px" }, font: { primary: "Inter, sans-serif" } });
    // null puts Outboard's own back, fonts kept.
    const reset = patchConfig(r.raw, { theme: null }, []);
    expect(reset.ok && reset.raw.theme).toEqual({ font: { primary: "Inter, sans-serif" } });
    const none = patchConfig({ theme: { color: { hue: 10 } } }, { theme: null }, []);
    expect(none.ok && "theme" in none.raw).toBe(false);
    expect(patchConfig(raw, { theme: { font: { primary: "Comic Sans MS" } } }, []).ok).toBe(false);
    const bad = patchConfig(raw, { theme: { color: { hue: 400 } } }, []);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toMatch(/^theme\.color\.hue: 400 is not a number from 0 to 360\.$/);
  });

  it("picks a theme by name and keeps every token as written", () => {
    const raw = { site: { name: "S" }, theme: { color: { hue: 30 }, font: { primary: "Inter, sans-serif" } } };
    const r = patchConfig(raw, { theme: { name: "rail" } }, []);
    expect(r.ok && r.raw.theme).toEqual({ name: "rail", color: { hue: 30 }, font: { primary: "Inter, sans-serif" } });
    if (!r.ok) return;
    // Harbor is the default: picking it writes no name.
    const back = patchConfig(r.raw, { theme: { name: "harbor" } }, []);
    expect(back.ok && back.raw.theme).toEqual({ color: { hue: 30 }, font: { primary: "Inter, sans-serif" } });
    // A colour change from Settings keeps the theme picked.
    const tuned = patchConfig(r.raw, { theme: { color: { hue: 90 } } }, []);
    expect(tuned.ok && tuned.raw.theme).toEqual({ name: "rail", color: { hue: 90 }, font: { primary: "Inter, sans-serif" } });
    expect(patchConfig(raw, { theme: { name: "Not A Name" } }, []).ok).toBe(false);
    expect(normalizeConfig({ site: { name: "S" }, theme: { name: "dial" } }).theme).toEqual({ name: "dial" });
  });

  it("saves for an admin, one commit, and the session carries it", async () => {
    const { outboard, store } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("PUT", "/outboard/api/settings", { theme: { color: { hue: 20 } } })).status).toBe(403);
    const cobie = await signIn(outboard, "cobie@example.com");
    const saved = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { theme: { color: { hue: 20, saturation: 0.5 }, radius: { base: "8px" } } });
    expect(saved.status).toBe(200);
    expect(saved.body.theme).toEqual({ color: { hue: 20, saturation: 0.5 }, radius: { base: "8px" } });
    const file = JSON.parse(new TextDecoder().decode((await store.read("main", "outboard/outboard.json"))!));
    expect(file.theme).toEqual({ color: { hue: 20, saturation: 0.5 }, radius: { base: "8px" } });
    expect((await cobie.json("GET", "/outboard/api/session")).body.theme).toEqual(saved.body.theme);
  });

  it("keeps what the site's own Settings pages save, by page, for an admin only", async () => {
    const r = patchConfig({ site: { name: "S", url: "" } }, { siteSettings: { analytics: { property: "G-123", range: 30 } } }, []);
    expect(r.ok && r.raw.siteSettings).toEqual({ analytics: { property: "G-123", range: 30 } });
    if (!r.ok) return;
    expect(normalizeConfig(r.raw).siteSettings).toEqual({ analytics: { property: "G-123", range: 30 } });
    const cleared = patchConfig(r.raw, { siteSettings: { analytics: null } }, []);
    expect(cleared.ok && "siteSettings" in cleared.raw).toBe(false);
    expect(patchConfig({}, { siteSettings: { "Bad Id": 1 } }, []).ok).toBe(false);
    expect(patchConfig({}, { siteSettings: { big: "x".repeat(20_000) } }, []).ok).toBe(false);
    expect(patchConfig({}, { siteSettings: [] }, []).ok).toBe(false);

    const { outboard } = testOutboard();
    const bo = await signIn(outboard, "bo@example.com");
    expect((await bo.json("PUT", "/outboard/api/settings", { siteSettings: { analytics: { range: 7 } } })).status).toBe(403);
    const cobie = await signIn(outboard, "cobie@example.com");
    const saved = await cobie.json<EditableSettings>("PUT", "/outboard/api/settings", { siteSettings: { analytics: { range: 7 } } });
    expect(saved.body.siteSettings).toEqual({ analytics: { range: 7 } });
    expect((await bo.json<EditableSettings>("GET", "/outboard/api/settings")).body.siteSettings).toEqual({ analytics: { range: 7 } });
    expect(await outboard.siteSetting("analytics")).toEqual({ range: 7 });
    expect(await outboard.siteSetting("other")).toBeUndefined();
  });
});

