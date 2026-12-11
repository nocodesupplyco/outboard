// A page for the mention field's browser tests: the field mounted in
// a shadow root, as the overlay mounts it, its text on window.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { setRoots } from "../src/overlay/layers.js";
import { MentionField } from "../src/overlay/mention-field.js";
// @ts-expect-error text import by esbuild
import css from "../src/overlay/overlay.css";
import { themeSheet } from "../src/server/theme.js";

declare global {
  interface Window {
    text: string;
    mount: (value: string) => void;
  }
}

const people = [
  { handle: "claude", name: "Claude", agent: true },
  { handle: "cobie", name: "Cobie Moss" },
];

function Field({ initial }: { initial: string }) {
  const [text, setText] = useState(initial);
  window.text = text;
  return <MentionField value={text} onChange={setText} onSubmit={() => undefined} people={people} placeholder="Write" label="Comment" />;
}

window.mount = (value: string) => {
  const host = document.getElementById("host")!;
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = themeSheet(":host") + (css as string);
  const root = document.createElement("div");
  const layer = document.createElement("div");
  layer.className = "layer";
  shadow.append(style, root, layer);
  setRoots(shadow, layer, host);
  createRoot(root).render(<Field initial={value} />);
};
