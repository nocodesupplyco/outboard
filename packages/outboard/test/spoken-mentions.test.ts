import { describe, expect, it } from "vitest";
import { spokenMentions } from "../src/overlay/mentions.js";

const people = [
  { handle: "claude", name: "Claude", agent: true },
  { handle: "cobie", name: "Cobie Moss" },
  { handle: "ana-design", name: "Ana Ruiz" },
];

describe("spokenMentions", () => {
  it("turns a said name into a mention", () => {
    expect(spokenMentions("At Claude make this headline shorter", people)).toBe("@claude make this headline shorter");
    expect(spokenMentions("Can you check this, mention Cobie", people)).toBe("Can you check this, @cobie");
  });
  it("takes the full name before the first name", () => {
    expect(spokenMentions("at Cobie Moss what do you think", people)).toBe("@cobie what do you think");
    expect(spokenMentions("at Ana, new colours please", people)).toBe("@ana-design, new colours please");
  });
  it("tidies what the recogniser already wrote as a mention", () => {
    expect(spokenMentions("@ Claude fix this", people)).toBe("@claude fix this");
    expect(spokenMentions("@Claude fix this", people)).toBe("@claude fix this");
  });
  it("leaves other words alone", () => {
    expect(spokenMentions("Look at the pricing table", people)).toBe("Look at the pricing table");
    expect(spokenMentions("at Claudette's desk", people)).toBe("at Claudette's desk");
    expect(spokenMentions("mail cobie@example.com", people)).toBe("mail cobie@example.com");
    expect(spokenMentions("nobody here", [])).toBe("nobody here");
  });
});
