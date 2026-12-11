// Dial (themes): a dark ring in Space Grotesk, with Phosphor's icons (MIT).
import type { ThemeDef } from "../types.js";
import icons from "../icons/phosphor.js";
import css from "./dial.css";

const parts: Pick<ThemeDef, "icons" | "fonts" | "tokens" | "css"> = {
  icons,
  fonts: { primary: { family: "Space Grotesk", file: "themes/SpaceGrotesk-latin.woff2", weight: "300 700" }, accent: { family: "Space Mono", file: "themes/SpaceMono-latin.woff2" } },
  tokens: { color: { scheme: "dark" }, radius: { base: "5px" } },
  css,
};
export default parts;
