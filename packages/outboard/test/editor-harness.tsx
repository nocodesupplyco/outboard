// A page for the editor's browser tests: the block editor mounted in a
// shadow root, as the overlay mounts it, with its Markdown on window.
import { createRoot } from "react-dom/client";
import { createRef } from "react";
import { setRoots } from "../src/overlay/layers.js";
import { BlockEditor, type BlockEditorHandle } from "../src/overlay/editor/BlockEditor.js";
// @ts-expect-error text import by esbuild
import css from "../src/overlay/overlay.css";
import { themeSheet } from "../src/server/theme.js";

declare global {
  interface Window {
    md: string;
    notices: string[];
    mount: (value: string, assets?: Record<string, string>, people?: { handle: string; name: string; agent?: boolean }[]) => void;
    flush: () => string;
  }
}

window.notices = [];
window.mount = (value: string, assets?: Record<string, string>, people?: { handle: string; name: string; agent?: boolean }[]) => {
  const host = document.getElementById("host")!;
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = themeSheet(":host") + (css as string);
  const root = document.createElement("div");
  const layer = document.createElement("div");
  layer.className = "layer";
  shadow.append(style, root, layer);
  setRoots(shadow, layer, host);
  window.md = value;
  const ref = createRef<BlockEditorHandle>();
  window.flush = () => ref.current!.flush();
  createRoot(root).render(<BlockEditor ref={ref} value={value} onChange={(m) => (window.md = m)} label="Body" notice={(m) => window.notices.push(m)} assetUrl={assets ? (id) => assets[id] ?? null : undefined} {...(people ? { field: true, people } : {})} />);
};
