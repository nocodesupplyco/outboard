// Capsule (themes): three round islands in DM Sans, with Iconoir's icons (MIT).
import type { ThemeDef } from "../types.js";
import icons from "../icons/iconoir.js";
import css from "./capsule.css";

const parts: Pick<ThemeDef, "icons" | "fonts" | "tokens" | "css"> = {
  icons,
  fonts: { primary: { family: "DM Sans", file: "themes/DMSans-latin.woff2", weight: "100 1000" }, accent: { family: "DM Mono", file: "themes/DMMono-latin.woff2" } },
  tokens: { color: { scheme: "dark" }, radius: { base: "7px" } },
  css,
};
export default parts;
