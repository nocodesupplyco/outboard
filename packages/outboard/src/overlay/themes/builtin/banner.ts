// Banner (themes): one full-width bar in IBM Plex, with Tabler's icons (MIT).
import type { ThemeDef } from "../types.js";
import icons from "../icons/tabler.js";
import css from "./banner.css";

const parts: Pick<ThemeDef, "icons" | "fonts" | "tokens" | "css"> = {
  icons,
  fonts: { primary: { family: "IBM Plex Sans", file: "themes/IBMPlexSans-latin.woff2", weight: "100 700" }, accent: { family: "IBM Plex Mono", file: "themes/IBMPlexMono-latin.woff2" } },
  tokens: { radius: { base: "2px" } },
  css,
};
export default parts;
