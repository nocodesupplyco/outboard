# Themes

A theme is a level above Outboard's ten base tokens. The tokens retune one
design; a theme can move the dock to a side rail, a dial or a full-width bar,
tell its layers apart with fills instead of lines, and bring its own openly
licensed icons and fonts. Settings only chooses among themes: each person
picks their own, with the settings that theme offers, and both are saved to
their account, so they follow them to every device they sign in on.

Every theme keeps the same release colour, used the same way, so whichever
one a site picks, you can always tell which release you're in.

## The six that ship

| Theme | Layout | What it is |
| --- | --- | --- |
| Harbor | `dock` | The dock as it has always been, and the default: the release row over the tools, outlined in the release's colour. |
| Rail | `rail` | Harbor on its side. A slim column at the window's edge, only as tall as its icons; a panel widens the same shape. Settings: edge (left, right, bottom), open height. |
| Dial | `dial` | A ring of tools round the mode, in a corner. The release is a slim bar across the top of the window, which is outlined in its colour. Settings: placement (in a corner, or drag anywhere), corner. |
| Banner | `bar` | One full-width bar in the release's tint with words beside the tools; panels open as a drawer. Settings: edge (top, bottom). |
| Ledger | `dock` | Harbor with no lines: toned panels, a high-contrast toolbar, solid icons. |
| Capsule | `islands` | Release, mode and tools as three round islands along the bottom; the tools' island grows into the open panel. One centred pill on a phone. |

On a phone each theme draws its own closed shape (Rail low on the thumb's
side, Dial tucked into the corner, Banner as a top bar and a tab bar, Capsule
as one pill), and a panel opens as a sheet in the theme's look, with the
mode, the view and every tool still along its foot.

Each person picks theirs in Settings › Appearance › Theme. The theme for
anyone who hasn't picked is the site's, in `outboard/outboard.json`:

```json
{ "theme": { "name": "rail" } }
```

The ten base tokens still apply on top of any theme, in the same `theme`
block (see the README's Customizing section). A theme sets its own tokens first;
the site's win.

## Making your own

A theme is code, a mod: write it in `outboard/mods/themes/<name>/` and hand
it to `defineOutboard`. Outboard builds `outboard/mods/` from the repository
with esbuild, so a theme's fonts, icons and CSS can be imported as files.

```ts
// outboard/mods/themes/night-rail/theme.ts
import { defineTheme } from "@nocodesupplyco/outboard/mods";
import plex from "./plex-sans.woff2"; // inlined
import chat from "./icons/chat.svg"; // as text
import css from "./theme.css"; // as text

export default defineTheme({
  id: "night-rail",
  name: "Night rail",
  blurb: "The rail, dark, in Plex",
  layout: "rail", // dock | rail | dial | bar | islands
  surface: "shaded", // outlined | shaded | flat
  labels: "never", // never | room | always
  icons: { "message-circle-more": chat }, // by Lucide's name; the rest stay Lucide
  fonts: { primary: { family: "IBM Plex Sans", file: plex, weight: "100 700" } },
  tokens: { color: { hue: 212, scheme: "dark" }, radius: { base: "6px" } },
  css,
  settings: {
    edge: { label: "Edge", choices: { left: "Left", right: "Right", bottom: "Bottom" }, default: "left" },
  },
});
```

```tsx
// outboard/mods/index.tsx
import { defineOutboard } from "@nocodesupplyco/outboard/mods";
import nightRail from "./themes/night-rail/theme.js";

export default defineOutboard({ themes: [nightRail] });
```

```json
// outboard/outboard.json
{ "theme": { "name": "night-rail" } }
```

What each part does:

- **layout** is one of Outboard's five shapes, and brings its behaviour with
  it: how the dock opens, where menus open, what a phone shows. A rail
  theme's `edge` setting, a dial's `placement` and `corner`, and a bar's
  `edge` are read by the layout, so name your settings the same to use them.
- **icons** are SVG markup keyed by the Lucide name they stand in for. The
  dock's are `message-circle-more` (Chat), `file` (Content), `search`,
  `inbox`, `settings`, `ellipsis` (More), `smartphone`, `monitor` and
  `layout-grid` (the view), `message-circle-plus` and `pencil` (the modes)
  and `chevron-down`. A name you leave out is Lucide's. Use an openly
  licensed set, and keep its licence beside the files.
- **fonts** are woff2 files, added under names apart from the site's own
  (`Outboard <family>`) so they never clash.
- **tokens** are the base tokens, under the site's own `theme` block.
- **css** is added to Outboard's shadow root after its own and the
  layout's. Outboard's class names may change between versions: prefer the
  tokens, and keep the CSS small.
- **settings** are each person's own, saved to their account. Outboard draws
  them in Settings › Appearance under the Theme row with its own controls; `when`
  shows one only while another has a given value. A theme never ships its
  own settings UI.

A site's theme loads with the site's mods, after the session, so on a first
visit the dock draws in Harbor for a moment before it.

## How it stays fast

Only the picked theme's icons, fonts and CSS load: each built-in theme is
a chunk of its own, fetched when it is the one named, and cached for good.
Its fonts are fetched the first time its type is drawn. The dock waits for a
picked theme's chunk on its first draw (it is small and cached), so it never
flashes in Harbor's icons first.
