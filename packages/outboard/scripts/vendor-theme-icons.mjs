// Vendors the built-in themes' icon packs (themes): for each pack, the icons
// the dock and its panels draw most, mapped from Lucide's names, written to
// src/overlay/themes/icons/<pack>.ts. A name a pack leaves out falls back to
// Lucide. Every pack is openly licensed (MIT or Apache 2.0); its licence is
// copied beside it.
//
//   node scripts/vendor-theme-icons.mjs <folder with the unpacked npm packages>
//
// The folder holds @phosphor-icons/core, @tabler/icons, remixicon and iconoir,
// each unpacked from `npm pack` into <name>-<version>/package/. Remix Icon is
// pinned to 4.7.0, the last release under Apache 2.0 (4.9 moved to a licence of
// its own that is not open source): `npm pack remixicon@4.7.0`.

import { readdirSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const from = process.argv[2];
if (!from) throw new Error("usage: node scripts/vendor-theme-icons.mjs <folder>");
const pkg = (prefix) => {
  const dir = readdirSync(from).find((d) => d.startsWith(prefix) && !d.endsWith(".tgz"));
  if (!dir) throw new Error(`no ${prefix}* in ${from}`);
  return join(from, dir, "package");
};
const out = new URL("../src/overlay/themes/icons/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

/** Lucide's name → each pack's file (without .svg). */
const MAP = {
  //                                phosphor (regular)        tabler (outline)          remix (fill)                         iconoir (regular)
  "chevron-down":                 ["caret-down",             "chevron-down",           "Arrows/arrow-down-s-line",          "nav-arrow-down"],
  "chevron-up":                   ["caret-up",               "chevron-up",             "Arrows/arrow-up-s-line",            "nav-arrow-up"],
  "chevron-left":                 ["caret-left",             "chevron-left",           "Arrows/arrow-left-s-line",          "nav-arrow-left"],
  "chevron-right":                ["caret-right",            "chevron-right",          "Arrows/arrow-right-s-line",         "nav-arrow-right"],
  "x":                            ["x",                      "x",                      "System/close-line",                 "xmark"],
  "plus":                         ["plus",                   "plus",                   "System/add-line",                   "plus"],
  "check":                        ["check",                  "check",                  "System/check-line",                 "check"],
  "search":                       ["magnifying-glass",       "search",                 "System/search-line",                "search"],
  "settings":                     ["gear-six",               "settings",               "System/settings-3-fill",            "settings"],
  "ellipsis":                     ["dots-three",             "dots",                   "System/more-fill",                  "more-horiz"],
  "inbox":                        ["tray",                   "inbox",                  "Business/inbox-fill",               "mail-in"],
  "file":                         ["file",                   "file",                   "Document/file-fill",                "page"],
  "file-text":                    ["file-text",              "file-text",              "Document/file-text-fill",           "page"],
  "message-circle-more":          ["chat-circle-dots",       "message-circle",         "Communication/chat-3-fill",         "chat-bubble"],
  "message-circle-plus":          ["chat-circle-text",       "message-circle-plus",    "Communication/chat-new-fill",       "chat-plus-in"],
  "message-circle":               ["chat-circle",            "message-circle",         "Communication/chat-3-fill",         "chat-bubble-empty"],
  "messages-square":              ["chats",                  "messages",               "Communication/chat-1-fill",         "chat-lines"],
  "pencil":                       ["pencil-simple",          "pencil",                 "Design/pencil-fill",                "edit-pencil"],
  "smartphone":                   ["device-mobile",          "device-mobile",          "Device/smartphone-fill",            "smartphone-device"],
  "monitor":                      ["monitor",                "device-desktop",         "Device/computer-fill",              "computer"],
  "layout-grid":                  ["squares-four",           "layout-grid",            "Design/layout-grid-fill",           "view-grid"],
  "send-horizontal":              ["paper-plane-right",      "send",                   "Business/send-plane-fill",          "send"],
  "paperclip":                    ["paperclip",              "paperclip",              "Editor/attachment-2",               "attachment"],
  "square-dashed-mouse-pointer":  ["cursor-click",           "click",                  "Development/cursor-fill",           "cursor-pointer"],
  "mic":                          ["microphone",             "microphone",             "Media/mic-fill",                    "microphone"],
  "trash-2":                      ["trash",                  "trash",                  "System/delete-bin-fill",            "trash"],
  "copy":                         ["copy",                   "copy",                   "Document/file-copy-fill",           "copy"],
  "link":                         ["link",                   "link",                   "Editor/link",                       "link"],
  "image":                        ["image",                  "photo",                  "Media/image-fill",                  "media-image"],
  "user":                         ["user",                   "user",                   "User & Faces/user-fill",            "user"],
  "users":                        ["users",                  "users",                  "User & Faces/group-fill",           "group"],
  "bot":                          ["robot",                  "robot",                  "User & Faces/robot-2-fill",         "brain-electricity"],
  "list-filter":                  ["funnel-simple",          "filter",                 "System/filter-3-fill",              "filter"],
  "eye":                          ["eye",                    "eye",                    "System/eye-fill",                   "eye"],
  "info":                         ["info",                   "info-circle",            "System/information-fill",           "info-circle"],
  "arrow-up-right":               ["arrow-up-right",         "arrow-up-right",         "Arrows/arrow-right-up-line",        "arrow-up-right"],
  "external-link":                ["arrow-square-out",       "external-link",          "System/external-link-line",         "open-new-window"],
  "refresh-cw":                   ["arrows-clockwise",       "refresh",                "System/refresh-line",               "refresh"],
  "rotate-cw":                    ["arrow-clockwise",        "rotate-clockwise",       "System/refresh-line",               "redo"],
  "folder":                       ["folder",                 "folder",                 "Document/folder-fill",              "folder"],
  "tag":                          ["tag",                    "tag",                    "Finance/price-tag-3-fill",          "label"],
  "globe":                        ["globe",                  "world",                  "Business/global-fill",                   "globe"],
  "log-out":                      ["sign-out",               "logout",                 "System/logout-box-r-fill",          "log-out"],
  "mail":                         ["envelope-simple",        "mail",                   "Business/mail-fill",                "mail"],
  "sun":                          ["sun",                    "sun",                    "Weather/sun-fill",                  "sun-light"],
  "moon":                         ["moon",                   "moon",                   "Weather/moon-fill",                 "half-moon"],
  "lightbulb":                    ["lightbulb",              "bulb",                   "Others/lightbulb-fill",             "light-bulb"],
  "circle-check":                 ["check-circle",           "circle-check",           "System/checkbox-circle-fill",       "check-circle"],
};

const PACKS = [
  { id: "phosphor", col: 0, licence: "MIT", dir: () => join(pkg("phosphor-icons-core"), "assets", "regular"), file: (n) => `${n}.svg`, lic: () => join(pkg("phosphor-icons-core"), "LICENSE") },
  { id: "tabler", col: 1, licence: "MIT", dir: () => join(pkg("tabler-icons"), "icons", "outline"), file: (n) => `${n}.svg`, lic: () => join(pkg("tabler-icons"), "LICENSE") },
  { id: "remix", col: 2, licence: "Apache-2.0", dir: () => join(pkg("remixicon"), "icons"), file: (n) => `${n}.svg`, lic: () => join(pkg("remixicon"), "License") },
  { id: "iconoir", col: 3, licence: "MIT", dir: () => join(pkg("iconoir"), "icons", "regular"), file: (n) => `${n}.svg`, lic: () => join(pkg("iconoir"), "LICENSE") },
];

/** An SVG file → its viewBox, whether it is drawn as lines, and its inner markup. */
function parse(svg) {
  const open = /<svg\b([^>]*)>/s.exec(svg);
  if (!open) throw new Error("no <svg>");
  const attrs = open[1];
  const viewBox = /viewBox="([^"]+)"/.exec(attrs)?.[1] ?? "0 0 24 24";
  // Drawn in lines: the svg says so, or leaves its paths unfilled (Iconoir strokes each path itself).
  const stroke = /stroke="currentColor"/.test(attrs) || /fill="none"/.test(attrs);
  const width = /stroke-width="([\d.]+)"/.exec(attrs)?.[1];
  let body = svg.slice(open.index + open[0].length, svg.lastIndexOf("</svg>"));
  body = body
    .replace(/<path stroke="none" d="M0 0h24v24H0z" fill="none"\s*\/>/g, "")
    .replace(/\s+/g, " ")
    .replace(/> </g, "><")
    .trim();
  return { viewBox, stroke, width: width ? Number(width) : undefined, body };
}

for (const p of PACKS) {
  const entries = [];
  const missing = [];
  for (const [lucide, names] of Object.entries(MAP)) {
    const path = join(p.dir(), p.file(names[p.col]));
    if (!existsSync(path)) {
      missing.push(`${lucide} → ${names[p.col]}`);
      continue;
    }
    const s = parse(readFileSync(path, "utf8"));
    entries.push(`  ${JSON.stringify(lucide)}: ${JSON.stringify({ v: s.viewBox, ...(s.stroke ? { s: s.width ?? 2 } : {}), b: s.body })},`);
  }
  const head = `// Generated by scripts/vendor-theme-icons.mjs — ${p.id} (${p.licence}, see ${p.id}.LICENSE).\n// Keyed by the Lucide name each one stands in for. Do not edit; re-run the script.\n\nimport type { IconPack } from "../types.js";\n\nconst pack: IconPack = {\n`;
  writeFileSync(join(out, `${p.id}.ts`), `${head}${entries.join("\n")}\n};\nexport default pack;\n`);
  copyFileSync(p.lic(), join(out, `${p.id}.LICENSE`));
  console.log(`${p.id}: ${entries.length} icons${missing.length ? `; missing: ${missing.join(", ")}` : ""}`);
}
