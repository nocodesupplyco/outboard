// Ledger (themes): Harbor without lines — toned panels in Inter, with Remix's solid icons (Apache 2.0).
import type { ThemeDef } from "../types.js";
import icons from "../icons/remix.js";
import css from "./ledger.css";

const parts: Pick<ThemeDef, "icons" | "fonts" | "tokens" | "css"> = {
  icons,
  fonts: { primary: { family: "Inter", file: "themes/Inter-latin.woff2", weight: "100 900" }, accent: { family: "JetBrains Mono", file: "themes/JetBrainsMono-latin.woff2", weight: "100 800" } },
  tokens: { radius: { base: "5px" } },
  css,
};
export default parts;
