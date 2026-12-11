// Skills: the repository's AGENTS.md and .claude/skills, read and
// changed through Outboard as plain files, and handed to the built-in agent.

import { describe, expect, it } from "vitest";
import { memoryStore } from "../src/server/store.js";
import { parseSkillFile, readSkills, skillFile, skillId, skillsFor, skillsPrompt, skillTitle } from "../src/server/skills.js";
import { CONFIG, signIn, testOutboard, USERS } from "./helpers.js";

const dec = (b: Uint8Array | null) => (b ? new TextDecoder().decode(b) : "");
const VOICE = "---\nname: brand-voice\ndescription: Writing or changing words on the site.\nlicense: MIT\n---\n\nPlain, warm and exact.\n";

function seeded(files: Record<string, string> = {}) {
  return memoryStore({
    files: {
      "outboard/users.json": JSON.stringify(USERS),
      "outboard/outboard.json": JSON.stringify(CONFIG),
      ".claude/skills/brand-voice/SKILL.md": VOICE,
      ".claude/skills/brand-voice/examples.md": "Before / after.\n",
      ".agents/skills/mast-layout/SKILL.md": "---\nname: mast-layout\ndescription: Building a page's layout on Mast.\n---\nUse the grid.\n",
      // The same name in both places: .claude's wins.
      ".agents/skills/brand-voice/SKILL.md": "---\nname: brand-voice\ndescription: Old.\n---\nOld.\n",
      ...files,
    },
  });
}

describe("skills as files", () => {
  it("names, parses and writes SKILL.md in the Agent Skills format, keeping other keys", () => {
    expect(skillId("Brand voice!")).toBe("brand-voice");
    expect(skillId("Ça marche")).toBe("ca-marche");
    expect(skillTitle("mast-layout")).toBe("Mast layout");
    const text = skillFile("brand-voice", "Words: headlines: buttons.", "Be kind.\n", VOICE);
    const { front, body } = parseSkillFile(text);
    expect(front).toEqual({ name: "brand-voice", description: "Words: headlines: buttons.", license: "MIT" });
    expect(body.trim()).toBe("Be kind.");
    expect(parseSkillFile("No frontmatter")).toEqual({ front: {}, body: "No frontmatter" });
  });

  it("reads the skills in both folders and the root instructions, AGENTS.md before CLAUDE.md", async () => {
    const store = seeded({ "CLAUDE.md": "Claude rules.\n" });
    const set = await readSkills(store, "main");
    expect(set.skills.map((s) => [s.id, s.path, s.description])).toEqual([
      ["brand-voice", ".claude/skills/brand-voice/SKILL.md", "Writing or changing words on the site."],
      ["mast-layout", ".agents/skills/mast-layout/SKILL.md", "Building a page's layout on Mast."],
    ]);
    expect(set.instructions).toEqual({ path: "CLAUDE.md", text: "Claude rules.", exists: true });
    const both = await readSkills(seeded({ "CLAUDE.md": "x", "AGENTS.md": "Agent rules." }), "main");
    expect(both.instructions.path).toBe("AGENTS.md");
    expect((await readSkills(memoryStore({ files: {} }), "main")).instructions).toEqual({ path: "AGENTS.md", text: "", exists: false });
  });

  it("gives an agent the skills it names, or all of them, and tells it to open one when needed", async () => {
    const set = await readSkills(seeded({ "AGENTS.md": "Sentence case everywhere." }), "main");
    expect(skillsFor(set.skills, []).map((s) => s.id)).toEqual(["brand-voice", "mast-layout"]);
    expect(skillsFor(set.skills, ["brand-voice"]).map((s) => s.id)).toEqual(["brand-voice"]);
    // Labels from before skills were files name no skill: every skill stays in use.
    expect(skillsFor(set.skills, ["copy editing"]).map((s) => s.id)).toEqual(["brand-voice", "mast-layout"]);
    const prompt = skillsPrompt(set, skillsFor(set.skills, ["brand-voice"]));
    expect(prompt).toContain("<instructions>\nSentence case everywhere.\n</instructions>");
    expect(prompt).toContain("- brand-voice (.claude/skills/brand-voice/SKILL.md): Writing or changing words on the site.");
    expect(prompt).not.toContain("mast-layout");
  });

  it("reads for anyone signed in, and changes as an admin's commit on the active draft", async () => {
    const store = seeded();
    const { outboard } = testOutboard({ store });
    const bo = await signIn(outboard, "bo@example.com");
    const read = await bo.json<{ skills: { id: string; title: string }[] }>("GET", "/outboard/api/skills");
    expect(read.status).toBe(200);
    expect(read.body.skills.map((s) => s.title)).toEqual(["Brand voice", "Mast layout"]);
    const ana = await signIn(outboard, "ana@example.com");
    expect((await ana.json("PUT", "/outboard/api/skills/brand-voice", { description: "x", body: "y" })).status).toBe(403);
    expect((await ana.json("PUT", "/outboard/api/skills/instructions", { text: "x" })).status).toBe(403);

    const cobie = await signIn(outboard, "cobie@example.com");
    await cobie.json("POST", "/outboard/api/releases", { name: "Spring" });
    const changed = await cobie.json("PUT", "/outboard/api/skills/brand-voice", { description: "Any words on the site.", body: "Plain and warm." });
    expect(changed.status).toBe(200);
    const onDraft = dec(await store.read("outboard/spring", ".claude/skills/brand-voice/SKILL.md"));
    expect(onDraft).toBe("---\nname: brand-voice\ndescription: Any words on the site.\nlicense: MIT\n---\n\nPlain and warm.\n");
    // On the draft only, published with it.
    expect(dec(await store.read("main", ".claude/skills/brand-voice/SKILL.md"))).toBe(VOICE);
    expect(store.commits.at(-1)).toMatchObject({ message: "Skills: change Brand voice", author: { name: "Cobie Moss" } });

    const added = await cobie.json<{ id: string }>("POST", "/outboard/api/skills", { name: "Pricing claims", description: "Changing a price.", body: "Check the claims." });
    expect(added.body.id).toBe("pricing-claims");
    expect(dec(await store.read("outboard/spring", ".claude/skills/pricing-claims/SKILL.md"))).toContain("name: pricing-claims");
    expect((await cobie.json("POST", "/outboard/api/skills", { name: "Pricing claims", description: "x", body: "y" })).status).toBe(409);
    expect((await cobie.json("POST", "/outboard/api/skills", { name: "No when", description: "", body: "y" })).status).toBe(400);

    const rules = await cobie.json<{ instructions: { path: string; exists: boolean } }>("PUT", "/outboard/api/skills/instructions", { text: "Sentence case." });
    expect(rules.body.instructions).toMatchObject({ path: "AGENTS.md", exists: true });
    expect(dec(await store.read("outboard/spring", "AGENTS.md"))).toBe("Sentence case.\n");

    const gone = await cobie.json<{ skills: { id: string }[] }>("DELETE", "/outboard/api/skills/brand-voice");
    expect(gone.body.skills.map((s) => s.id)).toEqual(["mast-layout", "pricing-claims"]);
    // The folder goes, files beside SKILL.md too; and the old copy in .agents with them.
    expect(await store.read("outboard/spring", ".claude/skills/brand-voice/examples.md")).toBeNull();
    expect(await store.read("outboard/spring", ".agents/skills/brand-voice/SKILL.md")).toBeNull();
  });
});
