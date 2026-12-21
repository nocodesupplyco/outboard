# Outboard: design brief

Outboard is an overlay (React in one Shadow DOM) over someone else's site, on desktop and mobile web. It has its own design system, the dock's, kept in `packages/outboard/src/overlay/overlay.css`. It is held to Apple's Human Interface Guidelines: principles and foundations apply, platform conventions where they fit.

Citations name pages of Apple's guidelines: `menus.md` is `developer.apple.com/design/human-interface-guidelines/menus`. A bare filename cites the page's opening and Best practices sections. *Judgment* marks a rule no page states.

## 1. Tokens

**Shadow root** (*judgment*):
- Tokens sit on `:host`, because `:root` matches nothing in a shadow tree.
- Sizes are px, because `rem` follows the host's `<html>`, often set to 62.5%. Zoom still scales px.
- `all: initial` doesn't reset custom properties, so define every token you read.
- Never style host elements.

**Fonts**
- Geist (variable, 100–900) for everything, Geist Mono (variable, 100–900) for small details; both SIL OFL, subset to latin, so Outboard can ship them open source (replacing General Sans and JetBrains Mono). Both are Outboard's own assets (`packages/outboard/assets/`), served at `/outboard/fonts/`.
- 450 is the lightest sans anywhere (12px body); the 11px secondary lines are 500 (`--wts`), so they hold up beside the body at a smaller size; labels and buttons are 550; the mono stays at 400.

On another site, `/fonts/…` points at the host's server, and Chromium ignores `@font-face` inside a shadow root. Serve the files from Outboard's origin and register them on the document, under names the host can't collide with:

```js
const face = new FontFace("Outboard Geist",
  "url(https://OUTBOARD_ORIGIN/outboard/fonts/Geist-latin.woff2) format('woff2')",
  { weight: "100 900", display: "swap" });
document.fonts.add(face);
face.load().catch(() => {}); // a host CSP may block it; the system stack then takes over
```

**The dock's tokens**, which replace the type and size tokens below:
- Type, three sizes: sans 12/18 (body, buttons, names, menu items, the mode and the release), sans 11/16 (status, quotes, notes, excerpts, and a section's label at 550 in faint: a menu's, Pages', search's), mono 10.5/14 only for a detail that is data rather than words — a time, a count, a badge or pin number, a tag, a keyboard shortcut, the state label (Live, Draft), a path or slug, a file, a size or zoom, code, the composer's locator; a time, a count, a tag and the state label are uppercase and tracked 0.04em, a path, a file, code and the locator keep their case. Touch draws the whole design at 1.25: 15, 13.75 and 13.1. A desktop draws it at the person's text size: 1, as drawn, the default and the floor, then 1.1, 1.2, 1.3 or 1.4, the whole dock at once; touch ignores it.
- Size: a 3px unit; controls 28, small controls 24, avatars 24, chips 20 (and mini buttons: 20 tall, 11px type, for a text action beside a title, and every button in a panel head's row, Save included), the release row 22; icons 14, and 12 in a field, beside a count or as a menu's check; icons are Lucide (ISC), 2px lines on its 24 grid drawn on the inner 22, so a 14px icon is a 15px drawing at a 1.3px stroke, Geist's icon weight; GitHub's mark is the one brand icon, Phosphor's. Touch: the same at 1.25, every proportion kept, with hit regions reaching 44pt (§2).
- Corners nest, inner radius plus padding equals outer: 4 in a 6px track in a 9px shell; the 8px panel in the 11px dock. No pill shapes.
- Depth, layered: an outlined control (a secondary button, the sort pop-up) and a field are a firmer hairline (`--edge-control`) and no shadow, so they read as interactive; every field — the comment and reply composers, a form's inputs, the on-page bar's link field, sign-in — fills one step below what holds it with the translucent `--field`, the same on paper, the shell or the HUD; a chip or Resolve is the quieter `--edge`; a filled one (primary, Publish, the mode while on) takes `--raise-fill`, a 1px drop; a selected segment or card is lifted (`--lift`: a hairline and a 1px shadow); a track, and a control that is open or active, is a flat fill one step off its ground; nothing takes an inner edge — no top light on a shell or a filled control, no shade in a track; a shell (`--shell`) holds white cards. Fields are flat: a hairline, no inner shadow. A text button is never words alone: it is outlined, or filled when primary, so it never reads as a title; only a comment card's Thread, an icon leading its words in the row of icon tools, stays borderless.
- A release's colour: the live site green, each release one of ten — clay, amber, olive, moss, teal, blue, indigo, violet, plum, rose — at one lightness and a muted, warm-leaning saturation, so they sit with the warm greys. A release takes the hue fewest open releases have when it's made and keeps it, so ten can be open before two share one.

**Themes**: a theme sits above the tokens and picks the dock's layout (`dock`, `rail`, `dial`, `bar`, `islands`), its surface (lines, fills or flat tones), whether tools carry words, an openly licensed icon set and font pair, then the tokens. Six ship (Harbor is the dock this brief describes); every one keeps Harbor's DNA: one release-tinted shape that grows into its panel, the release's colour used the same way (the marker, the tint, the outline), controls in their groups, the 3px chrome unit. Settings chooses the theme; its own settings are each person's. `packages/outboard/THEMES.md`.

**Theming**: ten base values drive every token above and below — `--outboard-color-hue`, `--outboard-color-saturation`, `--outboard-color-light`, `--outboard-color-dark`, `--outboard-color-scheme`, `--outboard-font-primary`, `--outboard-font-accent`, `--outboard-font-size`, `--outboard-radius-base`, `--outboard-space-unit`, set in `outboard.json`'s `theme` (set in code since the theme picker replaced Settings' colour page; spacing reaches gaps at full pace, the sides at half and never the dock, toolbar or panel headers) or on the `outboard-app` element. `server/theme.ts` writes the derived sheet once, for the overlay and the sign-in page:
- Type: the body is `font-size` (12) with a 1.5 leading; secondary is 11/12 of it with a 4/3 leading; detail 0.875 with 7/6. Control heights are the body leading plus a step: 28, 24, 20, the release row 22.
- Corners: a control is `radius-base` (4); a track +2 (6); a popover the track plus a unit (9); the dock's card ×2 (8); the dock that plus a unit (11).
- Neutrals: every grey is an oklab mix of `light` and `dark` — paper is white with 13% of `light`, the shell 77% `light` and the rest white, muted text `dark` 65% (light) or `light` 70% (dark) — so a cool or a warm pair carries through every rule, hover and shadow. Shadows and tints are `dark` at an alpha.
- The wheel: the live site and the ten release colours are `oklch(L, C × saturation, hue + turn)`, the turns and each colour's L and C kept as first drawn (clay −120°, amber −95°, olive −61°, moss −32°, teal +33°, blue +78.5°, indigo +110°, violet +138°, plum +173°, rose −147°), lifted for dark mode. A release keeps its slot name as the wheel turns. The state colours (ok, warn, danger) and the person colours stay literal, because they carry meaning; mentions and scrollbars are the dark neutral halfway to `warn`.
- Lengths in the sheet are multiplied by `--outboard-zoom` (touch 1.25, the person's text size), so the base values are as drawn at 1.

The colour values below are the original tokens, copied from tokens.css with rem converted to px; the derived sheet reproduces them to within a rounding step (ΔE under 1). Outboard follows the system appearance only (`dark-mode.md`), so the `[data-theme]` overrides are omitted.

```css
:host {
  all: initial;
  color-scheme: light;
  -webkit-text-size-adjust: 100%;
  text-size-adjust: 100%;

  /* type: exactly four sizes */
  --font-sans: "Outboard Geist", system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-mono: "Outboard Geist Mono", ui-monospace, "SF Mono", Menlo, monospace;
  --text-lg: 28px;  --leading-lg: 36px;  --tracking-lg: -0.01em; /* 1.75rem/2.25rem, weight 500 */
  --text-md: 14px;  --leading-md: 24px;                          /* 0.875rem/1.5rem: THE UI size */
  --text-sm: 12px;  --leading-sm: 16px;                          /* 0.75rem/1rem: meta */
  --text-xs: 11px;  --tracking-xs: 0.08em;                       /* 0.6875rem: labels, badges */

  /* baseline: 4px unit */
  --s-1: 4px;  --s-2: 8px;  --s-3: 12px; --s-4: 16px;
  --s-5: 24px; --s-6: 32px; --s-7: 48px; --s-8: 64px;
  --row: 40px; --row-compact: 32px; --measure: 68ch;

  /* color, light */
  --paper: #fdfdfb;
  --ink: #1d1c1a;          /* 16.7:1 on paper */
  --muted: #5f5d57;        /* 6.5 */
  --faint: #6c6961;        /* 5.4; 4.7 on --hud-active, the floor */
  --rule-c: #ecebe4;
  --rule-strong: #1d1c1a;
  --surface: #f0eee6;
  --sunken: #e7e5dc;
  --accent: #1d1c1a;       /* the accent is ink */
  --accent-ink: #f0eee6;
  --accent-soft: rgba(29, 28, 26, 0.07);
  --ok: #1d7a55;
  --warn: #96621c;
  --danger: #b3362b;

  /* the HUD: hairline and shadow made for floating over someone else's site */
  --hud-line: #edebe2;
  --hud-active: #efeee4;   /* hover and pressed fill */
  --hud-shadow: 0 12px 40px rgba(28, 26, 16, 0.14), 0 1px 2px rgba(0, 0, 0, 0.05);
  --frame: #ecebe1;
  --logo: #f8d47a;

  /* rules, shape, shadow, motion */
  --rule: 1px solid var(--rule-c);
  --rule-major: 2px solid var(--rule-strong);
  --radius: 8px;           /* fields, rows */
  --radius-pill: 999px;    /* every button, chip, tab, and the pill */
  --radius-overlay: 12px;  /* menus, popovers, palette, cards */
  --shadow-overlay: 0 8px 24px rgba(23, 25, 28, 0.14);
  --motion-micro: 120ms ease-out;
  --motion-overlay: 200ms ease-out;
  --scrim: rgba(23, 25, 28, 0.24);

  /* Outboard additions: derived, not in tokens.css */
  --radius-panel: 16px;    /* floating sidebar (app.css .hud__doc) */
  --ring-on-site: 0 0 0 2px var(--paper), 0 0 0 4px var(--accent); /* reads on any site color */
  --target: 28px;          /* HIG desktop default control */
  --target-bar: 32px;      /* pill buttons */
  --safe-bottom: max(16px, calc(env(safe-area-inset-bottom, 0px) + 8px));
  /* author colors, each with the text color that clears 4.5:1 */
  --peer-1: #2563eb; --peer-1-ink: #fff;     /* 5.2 */
  --peer-2: #db2777; --peer-2-ink: #fff;     /* 4.6 */
  --peer-3: #059669; --peer-3-ink: #1d1c1a;  /* 4.5 (white would be 3.8) */
  --peer-4: #d97706; --peer-4-ink: #1d1c1a;  /* 5.3 (white 3.2) */
  --peer-5: #7c3aed; --peer-5-ink: #fff;     /* 5.7 */
  --peer-6: #0891b2; --peer-6-ink: #1d1c1a;  /* 4.6 (white 3.7) */
  --peer-7: #dc2626; --peer-7-ink: #fff;     /* 4.8 */
  --peer-8: #65a30d; --peer-8-ink: #1d1c1a;  /* 5.5 (white 3.1) */
  --peer-agent: color-mix(in oklab, var(--rel) 55%, var(--ink)); --peer-agent-ink: color-mix(in oklab, var(--rel) 13%, var(--paper)); /* an agent, in its release's tones */

  font: 400 var(--text-md)/var(--leading-md) var(--font-sans);
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
}

/* touch: no sizes of its own — the overlay draws this design at 1.25 (scale.ts › TOUCH);
   a field keeps 16pt there (12.8px before the scale), or iOS Safari zooms the host page */

@media (prefers-color-scheme: dark) {
  :host {
    color-scheme: dark;
    --paper: #1d1c1a;
    --ink: #f0eee6;        /* 14.7 */
    --muted: #aaa79d;      /* 7.1 */
    --faint: #928f87;      /* 5.3; 4.6 on --hud-active */
    --rule-c: #2c2b28;
    --rule-strong: #f0eee6;
    --surface: #292825;
    --sunken: #151412;
    --accent: #f0eee6;
    --accent-ink: #1d1c1a;
    --accent-soft: rgba(240, 238, 230, 0.12);
    --ok: #4bbd8b;
    --warn: #d29a55;
    --danger: #e4776b;
    --shadow-overlay: 0 8px 24px rgba(0, 0, 0, 0.5);
    --scrim: rgba(0, 0, 0, 0.45);
    --hud-line: #2c2b28;
    --hud-active: #292825;
    --hud-shadow: 0 12px 40px rgba(0, 0, 0, 0.55), 0 1px 2px rgba(0, 0, 0, 0.4);
    --frame: #0b0c0e;
  }
}

/* Increase Contrast: the quiet voices step up one and the hairlines darken.
   Order matters: the dark rule comes last so it wins in dark mode. */
@media (prefers-contrast: more) {
  :host { --muted: #4a4842; --faint: #5f5d57; --rule-c: #cfcdc4; --hud-line: #cfcdc4; }
}
@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  :host { --muted: #c9c6bc; --faint: #aaa79d; --rule-c: #4a4842; --hud-line: #4a4842; }
}

*, *::before, *::after { box-sizing: border-box; }

/* Focus: 2px accent outline, offset 2px, always visible. On host content, use --ring-on-site. */
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    transition-duration: 0.01ms !important;
    animation-duration: 0.01ms !important;
  }
}

/* Reduced transparency: every surface is opaque. Only --scrim and --accent-soft
   are translucent, so there is nothing to switch off. Keep it that way. */
```

**Notes**
- `#fff` on the dark `--accent` is 1.16:1, a live bug in app.css's `.topbar__count`.

## 2. Hit targets

Touch: 44×44 hit regions. Desktop: 28×28 default, 20×20 floor (`accessibility.md › Mobility`). On a touch screen the overlay draws the desktop design at 1.25, so a phone shows the dock's proportions and not a second set of sizes; each control shorter than 44pt there reaches it invisibly above and below, never sideways into its neighbour, and a menu's stacked rows grow to 44 instead. On a page laid out wider than the phone (no viewport tag), that factor is multiplied by the ratio too, so these sizes hold as measured on the screen. `buttons.md` wants 44×44 hit regions even with a pointer, so extend desktop hit areas past the visible control where there's room.

| | Desktop (`pointer: fine`) | Touch (`pointer: coarse`), at 1.25 |
|---|---|---|
| Pill (in the dock) | 26×24 tools, the mode 24 tall, ▾ 21×24 | 32×30 visible, 44 hit |
| Icon buttons | 24×24, 14px icon, hit extended 4px | 30×30 visible, 44 hit |
| Resolve | 22 circle, hit extended 5px | 27.5 circle, 44 hit |
| Pins | 22 visible, 26 hit | 27.5 visible, 44 hit |
| Menu rows | 28 | 44 |
| Buttons, fields, the release row | 28; the label and Publish 22 | 35; 27.5 — all 44 hit |
| Chips and tags | 20 tall | 25 visible, 44 hit |

Leave about 12px between bezeled controls (`accessibility.md › Mobility`). Inside the pill, hit regions touch (`pointing-devices.md › Standard pointers and effects`).

## 3. Components

### (a) The dock and its pill
- **The dock.** One shell, tinted the release's colour, around the release row and one lifted paper card: the pill along the card's foot, and, open, the panel above it in the same card, a hairline between them. The release row is the one thing on the shell. Closed, it is fixed and centred at `bottom: var(--safe-bottom)` (`layout.md › Guides and safe areas`); open, it is the panel's frame (§b). Test with Safari's toolbar expanded and collapsed.
- **The release row.** The release's name sits flush in the row's left corner behind its marker, Outboard's micro mark in the release's colour (other releases in the menu take the mark's outer shape alone), its fill on hover and open starting at the card's left edge, as Review sits in the right; it opens a pull-down (`pull-down-buttons.md`): a "Viewing" label, the release you're on (checked) with Review & publish on a lifted card, then "Other releases" and New release… on the shell (`menus.md › Organization`). Picking one loads the site as that release. To the right, one label says where you are — Live, Draft or Building (a breathing dot) — and Review, in the release's colour, appears once the release has changes and opens its review; it says what it does, since publishing is the review's own last step. While the review is open it steps aside: the review's own Publish release runs full width along the review's foot, always in reach (`toolbars.md`), with a hairline only while the list runs on under it. The label is text, not colour alone (`color.md › Inclusive color`). Before the session answers the row is already there: the release this address showed last (General updates on a first visit), its menu held shut, the label reading Loading.
- **What happened.** A bar of its own at the top of the dock: a paper card on the shell, lifted like the panel, above the release row. A mark in a circle leads (a check on green, or an info mark on red for a problem; the card is the same either way), then the text — one line at the body size, the mark and the ✕'s ring a chip's size; past it an ellipsis, and a tap opens the rest with the mark and the ✕ held at the top — then a ✕. A confirmation runs six seconds, a ring round the ✕, the size of the mark, emptying as it goes (`progress-indicators.md`), held while pointed at, focused or the tab is away; a problem stays until dismissed, its ✕ in the same ring standing still. Never at the top of the page, away from the dock.
- **Loading.** Every panel waits the same way: the spinner over one line saying what, centred in the room it will fill (`loading.md`).
- **The review.** One list headed "Changes (n)" — content first, then code, each told by its icon — with Discard all opposite the heading, and ⋯ opposite each change's name and path: a menu of Move to (the other open releases, by their markers) over a separator and Discard change, last and in red (`menus.md › Organization`). One change moves or discards at once, the commits after, with the history to fall back on; Discard all asks inline, turning into Cancel and a red Discard all where it stood (`alerts.md`: confirm only what is hard to undo, in place where the person is looking). The count is the heading's alone, so the bar carries only Published. While it reads, a small ring over "Reading the release…" sits in the middle of the panel, once (`progress-indicators.md`: indeterminate, with a label; it breathes instead of spinning under Reduce Motion).
- **Role.** The pill is a toolbar (`role="toolbar"`), not a tab bar: it acts, it doesn't navigate (`tab-bars.md`). Three groups, flat on the dock's card: the mode control; the view beside it, past a hairline; and the tools [chat, pages, search, notifications], always at its right edge. A mode that is on fills in ink; anything else open or active (the open tool, a menu's caret, a view that isn't this device's) sinks (`toolbars.md › Item groupings`). Each tool opens a panel; the view isn't one, so it sits apart from them.
- **Mode button.** A toggle button (`toggles.md › Mobile`), its word alone with no icon, so the two sides of the dock keep space between them: "Comment", or "Commenting" with the whole control, chevron included, filled `--accent`, so more than color changes (`toggles.md`). Both words share one cell, so the button never changes width. Use `aria-pressed`, with the visible label as the name.
- **▾.** A pop-up button for Comment and Edit on a card, each with its key (C, E; the chosen one needs none), and QA… (Q) on the shell below: a one-off action, not a mode (`pop-up-buttons.md`; `menus.md › Toggled items`). The caret flips while open. The keys work on the page unless the person is typing, holds a modifier, or a dialog is open.
- **View.** A pull-down button (`pull-down-buttons.md`): the icon of what the page shows as and a caret, opening a card of Mobile, Desktop and Canvas, each with its icon on the right, the current one's icon replaced by the check, as the mode menu's shortcut is. It reads this device's own kind until another is picked — that one is no preview at all — and is sunk while it shows anything else. Mobile on a desktop or Desktop on a phone is the device preview (§f); Canvas lays out the release's pages (§g). A touch device's menu has no Canvas: Mobile and Desktop only (§g › Entry).
- **Tools.** Chat, Content, Search (⌘K), Inbox and Settings (the gear; Search is its own tool again) each open their panel; the open one is lifted, and pressing it again closes the panel. Names: "Inbox, 3 unread", "Chat", "Content", with `aria-expanded`.
  - Unread notifications get a dot. New items appear in place, never as timed toasts (`notifications.md › Badging`; `accessibility.md › Cognitive`).
- **Badge.** Accent fill (`branding.md`), 16px, mono numerals optically centred, a ring in the dock's tint, capped at "99+". Notifications count unread items, cleared when opened (`notifications.md › Badging`); Chat counts open threads.
- **Menus.** Dropdowns rise and fade in over 160ms, 8px above the closed dock and lined up with its left edge. Labels sit left, a shortcut or an icon sits right, and on the chosen item the check takes its place.
- **Trade-off.** `layout.md › Desktop` advises against controls at the bottom of a window. Accept it, and mirror every pill command in ⌘K (`toolbars.md › Desktop`).

### (b) Sidebar
An inspector (`panels.md`) with the same functions at every size (`layout.md › Size classes`). The viewport chooses how it appears, never the device:
- **Split.** While the site keeps at least 768px (*judgment*): a 1pt `--hud-line` divider, an 8px drag band, width 320 to 560, default 380 (`split-views.md › Desktop`). The shell keeps 8px in (4 floating), so the pill clears the window's rounded corner.
- **Floating.** One panel, closed or open: the dock stands at the left, the centre or the right of the bottom edge, 12px in, and opening a panel grows it straight up out of the closed dock, the same width, the same bottom, the same place. 330 wide by default, 310 to 640 by its side edges: both, centred, growing from both sides; the free one against a side. Closed, the dock keeps the width. Only a page open in the editor opens wider, at 640, and its edges drag it 340 to 1200 (in split, up to what leaves the site 768), a width of its own kept apart from every other panel's; Review release and the rest keep the dock's width.
  - Its grip, the bar on its top edge (shown under the pointer, while dragging or focused), moves it: let go in a third of the window and it glides there from under the pointer. Open, the grip and the top edge also set its height; the bottom never moves. The grip is a focusable button: ← → move the dock a place, ↑ ↓ change the height (`accessibility.md › Mobility`).
  - Split collapses to floating as the window narrows (`sidebars.md › Desktop`). Only split has a side to choose in the settings; floating, the dock is wherever it was put.
- **Compact** (≤600px wide or ≤500px tall). A nonmodal sheet (`sheets.md › Anatomy`) that grows up out of the closed dock: closed, the dock spans the screen inside an 8px gutter, and open it keeps those edges and that bottom, so opening a panel only makes the dock taller.
  - **Minimized.** Settings › Appearance › Dock offers Open and Minimized in every theme, kept in the browser as the layout is; H does the same on a keyboard. Minimized, everything Outboard draws round the page is put away but the release you are in, as a tab flush against the window's edge, as tall as the release's selector and no more, with no room kept for a home indicator: it is meant to be small and out of the way. The tab shows the release and does one thing, open the dock; the release's menu is the open dock's. What stays is the theme's own release marker at the nearest edge: the selector on the bottom edge (Harbor, Ledger, and Capsule's dark island), the mark alone half way up Rail's side, a small round of it in Dial's corner, a tab hanging from the top under Banner, whose bar gives the page its room back. Harbor's closed dock also minimizes when its grip is dragged down, and on a phone, which has no grip, when it is swiped down by any part that isn't a button. Harbor and Ledger morph: the shell shrinks into the tab while the release's name travels to its place and the rest fades, with nothing laid out again on the way. Pins stay on the page. A panel asked for by its key opens the dock with it, and a problem to report brings the dock back to say so.
  - **Split, on a phone.** Settings › Appearance › Layout offers Split and Floating on a phone too, the same setting as a desktop's. Split attaches the dock to the screen's bottom edge, edge to edge and square, a line along its top as a desktop's split column has along its side: closed, a bar along the bottom with its foot padded clear of the home indicator, and the site is a frame above it, as a desktop's split site is beside its column, so it scrolls entirely above the dock; a panel opens over the frame without resizing it; open, the sheet grows up out of it with the same edges, and at the large detent fills the screen, square, its top clear of the status bar — the room a larger text size or the page editor wants. With the keyboard up it stands on the keyboard and reaches the top. Floating keeps the 8px gutter.
  - Every panel opens at the large detent, so chat, pages, search and notifications all open the same way; the grabber drops it to medium. Include a grabber, swipe-down, and a Close button (`sheets.md › Mobile`).
  - The grabber, the release row and the panel's head (or a thread's or an entry's bar) all drag the sheet; none of the sheet's chrome scrolls the site behind it, and a tap on those rows still reaches their buttons.
  - Set `overscroll-behavior: contain` (`scroll-views.md`).
- **Show and hide.** Through the pill, search, or a shortcut (`split-views.md › Desktop`). Floating or compact, the panel grows up out of the closed dock opening and folds back down into it closing.
- **The panel's head.** The title on the left; on the right, the panel's own tools as icons beside ⋯ and Close — chat: search, sort and tags; Pages: search and New page; notifications: search — so the list starts right under the head (chat: the resolved check first, then search, sort and tags). Search is one bar for every panel: its icon brings the bar out full width under the head, focused (`search-fields.md`), and is lifted while it's out; the icon again, or Escape in the bar, puts it away and clears it, and moving to another panel does too, so no list is ever filtered by a bar you can't see. Sort and tags are pull-downs (`pull-down-buttons.md`) with the choice checked, each lifted while it changes the list.
- **List rows.** One row for search and notifications: a muted 14px icon centred on the first line, the words, and a hint, check or time on the right, on the first line too.
- **The inbox.** Notifications read like Mail: a row opens the item in full in the panel, the list a back button away (`navigation-and-search.md`), the newer and older items a chevron up and down in the bar beside "3 of 12" (Mail's own step). The detail reads top down — who did what and when; the heading (a comment's page, a review item's title); the path and release; what it's about (the quoted words, the request it answers); the words in full; what changed, as the release view draws it; then the actions under a hairline, the primary filled, at most one: read, then act (`buttons.md › Best practices`). A comment's actions are Open comment (Answer, for a question) and Go to page; a review item's sit in two tiers (`buttons.md › Best practices`: one prominent button, the rest visually lighter): its `agent` actions and Explain (Discuss, once someone has replied) as buttons, then Dismiss, a link, Go to page and Undo as quiet text links beneath. Decided, its choices give way to the decision in the green ink and Undo. Pinned to nothing, an item opens in the panel from any release — no switch.
- **The open dock.** The panel sits between the release row and the pill. Floating, the panel rises out of the closed dock where it stands; split, it is the column beside the site, square, with a line on its inner edge; compact, it is the sheet, pill along its bottom.
- **Header.** The panel's title, then its tools and Close; who else is here sits on the dock's top beside the release's state, for the whole app; Settings is its own panel from the pill's gear, with pages for the site's Agents and Prompts that push in with a back chevron, as iOS Settings does. Layout changes only in the settings, and this browser remembers it. A thread, an entry and a review have their own bar instead. Don't bind ⌘, because the browser owns it. The title is an `h2` (`voiceover.md › Navigation`).
- **Search's actions.** Each action answers to its title and to a few words people use for it: New page to "Add page" and "Create page", Check for problems to "QA" and "Proofread" (`searching.md`: people search in their own words). A handful each, never a thesaurus.
- **Search.** At the top of the sidebar (`search-fields.md › Tablet and desktop`), with the scope in the placeholder: "Search open" (`searching.md`).
  - It filters as the person types and has a Clear button (`search-fields.md`).
  - No autofocus on touch. Sort is a pop-up button.
- **A comment's bottom row.** One row under the words, read like a Slack message's foot: the thread (the faces of who replied, the latest two, then `+N`, stacked like who's here on the dock; the reply count), then the agent's state while there is one. It never wraps: the thread keeps its width and the state ends in an ellipsis if it must, so the row is the same at any width and text size (`layout.md`). A comment with no replies shows Thread in the same place. Inside its thread the row is the state alone. The state is set in the date stamp's mono at its size, in sentence case (the owner's call, 2026-12-20): it reads as the comment's second line of data, apart from the thread's words beside it. Metadata, Tags, View screenshot and Go to page are in the comment's ⋯ menu, above its actions; Metadata and Tags open in the menu's place with a back arrow on top, never a menu over a menu (`menus.md`). A message pinned to nothing has no Metadata or Go to page. What sits opposite a menu label is a datum (how many tags, the page's path) in the mono a row's detail wears in Pages; a tag's row leads with the tag icon, like a row there.
- **Open and Resolved.** One list, not tabs: Open is the chat, an agent's waiting and working threads included, each saying so on its status line; the circle check beside search is a toggle button (`toggles.md`) that swaps the list for what's resolved, filled green while on, the title reading "Resolved". No count: nothing resolved asks anything of anyone. In General updates, Resolved ends in "Show published", the past publishes grouped by publish; a release's Resolved is flat.
  - Open is the default. The button is `aria-pressed`, its tip "Show resolved" or "Show open"; the list is a labelled region.
  - Empty states offer a next step (`writing.md`), centred in the list's space. On Open the message box below already is one, so the words point at it and no button repeats it. Open's empty state is the start-a-comment icon (Lucide `message-circle-plus`, 28px with a 1.5px line, muted) above "Post a message below, or pin a comment to something on the page.", its lines balanced.
  - In General updates, Resolved holds what the draft resolved, not yet live. What a publish took live is history: one outlined button at the foot of the list, after what the draft still holds, **Show published** with its count and a caret, a disclosure button pointing down while hidden and up while shown (`disclosure-controls.md`), that shows those comments below it, scrolled into view as it opens, under a mono label per publish ("Published Oct 23, 3:02 PM · Cobie"), and "Not yet published" over the rest. Its empty state says so: "Resolved messages collect here until General updates publish."
- **Tags.** Filter tokens (`search-fields.md › Scope bars and tokens`) built as `aria-pressed` buttons. Selected means an ink fill plus a check (`toggles.md`). Show "Clear" while any tag is on (`menus.md › Toggled items`).
- **Cards.** An `<article>` with the author as an `h3` and a numbered avatar beside it in its release's tones: the release name's ink behind the dock's tint, the same tones in gray once resolved, never dimmed. Hovered or selected, a card takes the tab bar's `--surface`. The top row is the name and a mono time, then ⋯ and the resolve button: a check in a circle, always top right, filled green once resolved.
  - Selecting a card scrolls the page only as far as needed (`scroll-views.md`). Card and pin stay highlighted (`split-views.md`).
- **⋯ menu.** "Copy link", a separator, then "Delete…" last and in red (`menus.md › Organization`; `context-menus.md`).
  - If deleting can be undone, offer Undo and no alert (`alerts.md`).
  - Otherwise confirm. Cancel isn't the default, and Escape cancels (`pull-down-buttons.md`; `alerts.md › Buttons`).
- **Card toolbar.** "3 Replies" stays apart from the icon buttons (`toolbars.md › Item groupings`).
- **Tags.** Not in the card's body: an icon beside Details, whose tip names them and whose press opens a popover listing each with − (remove), above a field that adds one on Return, offering the site's tags as you type (`popovers.md`). The same icon in the list and the thread.
  - Metadata opens a popover: tooltips describe controls rather than carry data, and hover fails on touch (`offering-help.md › Desktop`).
  - A tooltip in the open dock stays inside the dock and wraps to its width; what just happened (a confirmation, a problem) reads in the dock, a row above the release row.
  - Screenshots get descriptive alt text (`voiceover.md › Descriptions`).
- **Chat.** The panel is the release's chat: pinned comments and messages pinned to nothing in one list, oldest first, read up from a message field at its foot — the thread's reply box (the one composer), its placeholder "Message <release>". It opens at the end, by the newest, and stays there as messages arrive while you're at the end; scrolled up, it stays put. A message's card opens its thread; a comment's card goes to its pin.
- **Thread.** Opens in the sidebar. Back is a chevron named "Back to chat" (`toolbars.md › Navigation`).
  - The agent's newest reply holds the request's Changes, inset under its words so they read as its own: a disclosure button near what it shows (`disclosure-controls.md › Disclosure buttons`), labelled "Changes" with a count, its chevron down when closed and up when open. Inside, Before and After side by side, then what changed.
- **Review.** The review's status rows read what's done first, then what's still open, so the eye lands on the work left at the end of the list, just above the changes. An open finding of the content check carries one small bordered button, Resolve with Claude (the agent's name, its robot icon), under its instances: it drafts a message to the agent in the chat's box with every instance and its file, opening the chat at the large detent, and sends nothing. The person reads, edits and sends it (`entering-data.md`: nothing sends for them); once sent, its thread opens, where the agent answers and they decide together. A phone's finger gets the full control height (`buttons.md`).
- **Composer.** Typing @ opens suggestions. Return or Tab inserts one, Escape closes only the list, and a mention is one token (`token-fields.md`), drawn in the field as it will be posted: the warm `--mention` chip and the mention's weight. Posted, a chip keeps a unit of padding, two pixels of margin and a pixel above and below, so the space beside it shows and chips on stacked lines stay apart. In the field, where CSS width would move the caret, the padding is invisible spaces the field shows and the text never keeps: a six-per-em inside the chip, a hair outside. Empty, the field is one line tall — the placeholder's — and grows a line at a time as the words wrap, to its cap; the attach and send row sits below it.
  - On desktop, Return sends. On touch, Send sends; it's disabled while there's nothing to send (`entering-data.md`).
  - Say who will see it and that a screenshot and browser details attach (`privacy.md`).
  - One box everywhere: the new comment, the chat's foot and a thread's reply. Files waiting to go sit above the words, each a small chip — a thumbnail or file icon, the name, and its ✕ at the end past a hairline; a bar below holds Attach (a paperclip) on the left and Send on the right — a paper plane pointing on, an icon with a tooltip, no word, filled in the accent once there's something to send (`buttons.md`: an icon button for a familiar action). Pasting or dropping a file attaches it; a file dragged anywhere over the window lands in the open box, whose dialog or panel tints, rings in the accent and reads "Drop to attach". Tapping a waiting chip previews the file before it goes. A sent comment's files are the same chips, in a row right after its words, so a thread stays short in the dock; a tap opens the viewer, which steps through all of that comment's files: a picture large, video and audio playing, a PDF in its frame (with Open in a new tab, since a phone's browser shows only its first page there), text as text, and any other file as its name and a Download button.
  - The words and its bar sit on a lifted card; what it's on and who sees it sit on the shell around it.
  - The picture viewer steps through a set: a change's Before and After, or a comment's images, open together; ‹ › beside Close and the left and right arrow keys move between them, and the title counts ("Before · 1 of 2"). On a touch screen a horizontal swipe steps too: the picture follows the finger, a drag past a fifth of its width or a flick moves on, a shorter one springs back, and the next slides in from the side it came from (none with Reduce Motion). A tall picture also scrolls in its frame: a touch's first few pixels decide between the two, sideways swipes and up or down scrolls, so neither steals the other; a comment's attachments swipe across text and file cards too, never over a player or a PDF.
  - A comment's files: pictures as thumbnails that open large with a download, everything else a chip (type, name) that opens in the browser, with a download beside it. While a file uploads, a hairline along its foot fills; the comment itself is already posted.

### (c) Pins, highlight, pin composer
- **Highlight.** Only in Commenting mode with `(hover: hover)`. Use `--ring-on-site`, with no fill, scaling, shadow or label: the ring alone says what a click would mark (`pointing-devices.md › Customizing pointers`).
- **Targeting.** Capture clicks so the host's links don't fire. On touch, the first tap highlights and composes.
  - By keyboard: ↑ parent, ↓ child, ← and → siblings, Return composes. Announce the target (`accessibility.md › Speech`).
- **Pins.** The thread's number, as its card shows it: the release name's ink with the dock's tint for numerals until it is read here, then `--ink` with `--paper` numerals, so what is new stands out; a person's own threads start read. A `--paper` ring. A resolved pin shows a check, not just gray (`accessibility.md › Vision`).
- **Pin composer.** A floating dialog on every width: beside the element on a desktop, never over it (`popovers.md`); on compact widths inset from the edges above the keyboard, every corner round, no grabber — a short task, not a sheet. Its X (top right, "Discard"), a tap outside or Escape discards it; there is no Cancel button.

### (d) Search (⌘K)
- **A panel, not a dialog**. The pill's search button and ⌘K open it in the dock, like Pages and Comments, under the release row, so what it opens and the page it starts belong plainly to that release; nothing modal sits over the site (`modality.md`: keep modality to what needs it). Escape, the button again or Close closes it; New page's step goes back to search first.
- **Contents.** Every command, each with its shortcut (`menus.md › Labels`), then releases, pages (paths in mono, as Pages shows them), content and everywhere the words appear. The field is focused on open (`search-fields.md › Tablet and desktop`). New page names the release the page starts in.
  - Before typing, show recents with "Clear Recents" (`searching.md`). Results update as the person types (`search-fields.md`).
- **Shortcut.** Bind ⌘K only while Outboard is active, because host sites bind it too (*judgment*).

### (e) Sign-in (passkeys)
- **Frame**. The page is the dock: a release-coloured shell with "Outboard" and the micro mark in its release row, the version in the status tag at its end, and one lifted paper card holding the form, in the dock's type, sizes and controls (1.25 times on touch). The colour is a release colour drawn at random on each load; after ten seconds it drifts through every one in a shuffled order, 8s a colour — never with reduced motion (`motion.md`), resting while the page is hidden. The page behind is the shell's colour at 20%.
- **When.** Ask on the first action that needs an account, never on page load. Each button names its method: "Sign in with a passkey" first, the one tap; "Email me a sign-in link" below an "or" only when a mailer is set up (`managing-accounts.md`: prefer passkeys, a method that needs no password). Without email, the page says where a link comes from: "Ask an admin for a sign-in link."
- **A copied link.** It never signs in on opening (a chat app's preview fetches it): "Continue as Ana Ruiz", then "Sign in faster next time" with "Save a passkey" and "Not now" — never forced (`managing-accounts.md`).
- **Settings.** Profile lists your passkeys (the device, when) with Add a passkey; a Person page has Copy sign-in link and Sign out everywhere, which confirms as destructive (`alerts.md`).
- **Field.** A visible "Email" label with the hint "name@example.com", validated when focus leaves the field (`text-fields.md`).
  - Markup: `type="email" autocomplete="email" autocapitalize="none" enterkeyhint="send"` (`virtual-keyboards.md`).
  - Errors under the field say what to do (`writing.md`).
- **Sent.** "A sign-in link is on its way to ana@example.com." Avoid "we" (`writing.md`). Offer "Resend link" with a visible countdown.
  - Never close the card on a timer (`accessibility.md › Cognitive`).

### (f) Device preview
- **The button.** The pill's view pull-down (§a): Mobile on a desktop, Desktop on a phone. It is lifted while on; picking this device's own kind, or Escape once no mode is on, comes back to this screen's size.
- **The stage.** The site's area becomes a quiet `--surface` backdrop below everything Outboard draws, and the page stands on it in the split layout's same-origin frame, lifted (`--hud-shadow`), so the site's own media queries answer to the frame's width. The dock stays this device's dock Only the frame scrolls: the backdrop is still, and the window under it is held (its own scroll bar hidden) while the site shows in a frame — split, a preview or the canvas.
- **The size bar.** Above the frame, as a browser's device toolbar has it, on one lifted bar: the device, a pop-up of common ones with each one's size (`pop-up-buttons.md`) — "Custom" when the size is none of them —, then the width and height in mono, each typed (Return or leaving the field sets it, Escape puts it back, ↑ ↓ step by 1, 10 with Shift), and the zoom when the frame is shrunk to fit. On a phone the size reads rather than types, and the zoom fits the frame again. Last, after a rule, Close (✕): back to this device's own view — Desktop from the phone preview, Mobile from the desktop one (`toolbars.md`: a bar's own way out at its end).
- **A phone, on a desktop.** 390 × 844 each time the preview opens, centred under the bar, its top fixed, shrunk to fit when the window is shorter or narrower than it (a tablet on a laptop), never enlarged. The left, right and bottom edges are resize handles standing 8px off the frame — a short bar, faint until hovered, dragged or focused — and the side edges keep it centred, so the edge follows the pointer. Arrow keys resize by 8px, 40 with Shift (`accessibility.md › Mobility`).
- **A desktop, on a phone.** 1440 × 900 (or a laptop's, or a large desktop's) shrunk to the screen's width. Two fingers pinch it, up to 150%, about the point between them; one finger drags it once it is larger than the screen, and past its edge scrolls its page; let go moving, it glides to a stop (none under Reduce Motion); a double tap goes between fit and 100% (`gestures.md` — the platform's own pinch and double tap, with their usual meanings). Taps reach the page, so links, pins and Edit mode work as anywhere.
- **Comments at their size.** A comment records the viewport it was made at. Opened from a card, a link or a notification, one made on the other kind of device opens the preview at its size, and one made on this kind closes it. A pin pressed on the page opens its thread where it is.

### (g) The canvas
- **Desktop only.** A touch device has no canvas: its view menu leaves Canvas out and a saved Canvas view opens as the Desktop preview, one page a screen tall, with the dock's page arrows to step through the release (§b › the state badge). What this section says of a touch device is how the board behaves should one ever open there.
- **The page arrows.** In a draft release of two or more pages, the dock's state badge holds a previous and a next arrow about a count in mono ("3/6"); on a page the release doesn't hold, Draft sits between them and either arrow enters the release. They step through the release's pages in every view, wrap at the ends, and carry tooltips (Previous page in release, Next page in release; `offering-help.md`). While the review is open the badge is plain Draft. On touch each arrow's hit region reaches 44pt.
- **Entry.** Canvas in the pill's view pull-down (it was a toggle beside New page in the Pages panel). In a release it shows the release's pages — those it changed, those commented on in it, those added by hand — and keeps up as pages are added or taken out; outside one, every page. Escape with no page worked in, it closes. The view pull-down is its only entry; opened while a preview shows, closing it goes back to that preview. On a phone, opening it puts the sheet away.
- **The surface.** The site's area becomes a dotted `--surface` that pans and zooms as a design tool's does: drag the surface or scroll to move; pinch, or hold Control (⌘) and scroll, to zoom about the pointer, from 2% to 200% — 50% on a touch device (`gestures.md`). The fingers are one gesture wherever they land, on the surface or in the page worked in, and the page itself never zooms. The dots stay 14px or more apart at any zoom. Scrolling over a page moves the canvas too: a page on the canvas never scrolls itself.
- **Pages.** Each page is a desktop (1440 wide) at its whole length, side by side in one row, their tops aligned, 160px apart. It opens showing the whole row's tops, and stays fitted as pages arrive until it is moved; a touch device opens on the page that was being looked at, across its width and marked with the ring (the first page when that one isn't here), the rest a swipe away. Each page's name, path, a New tag and its open comment count sit above it, screen-sized; on a page added by hand, an × takes it out. A page is a picture until it is large enough on screen to read; then it is the page, live — on a touch device it stays a picture (The budget, below). Viewport heights in the page (a 100vh hero) stay a 900px window's, so a long frame doesn't stretch them. A page with no picture yet shows its name on its own background colour, remembered from its last load (a page not yet loaded takes the colour of one that has been), so a dark site never flashes a white page. A page tapped, or big enough to read, that is still loading shows the spinner alone, in the page's own text colour, in the middle of what shows of it, after 180ms so a quick load never flashes one; the page's name steps aside for it (`progress-indicators.md`).
- **Adding.** In a release the row ends in a dashed slot, Add a page; it and the bar's Add page open a list of the site's other pages to type into and pick from (↑ ↓ and Return; it stays open to add several; Escape or a click away closes it). A page added shows at once.
- **Working in a page.** On a touch device a tap on a page opens it live in the Desktop preview (§ the preview, 1440 × 900 shrunk to the screen's width), where it takes comments and edits; the preview's close is then a back arrow, Back to Canvas, which returns to the canvas on that page without loading the page under it again. A comment's card closes the canvas and opens as it does without one. Elsewhere, click a page: it takes a 2px accent ring and is the page Outboard works on — follow its links, comment, edit. Too small to work in, the camera flies in (320ms, eased; none under Reduce Motion) on the part tapped, at the page's width. A comment's card or a notification flies to its element, a third of the way down. A comment made here records the part on screen as its viewport and scroll, and its screenshot is of that part. A click on the surface, or Escape, lets go of it.
- **The bar.** Top left, on one lifted bar: the release's name (or what is shown) and how many pages, Add page in a release, the zoom (pressed, the whole row again) and Close.
- **The budget.** At most four pages run live at once (none on a touch device): the one worked in, then those readable nearest the middle, then — two at a time — those not yet loaded this visit. Each page loads once per visit to measure it and take a fresh picture, one at a time and only while the canvas is still. Pictures and lengths are remembered in the browser between visits, so the row opens at once at its real shape. Everything is drawn at the size it shows: tiles are laid out in screen pixels at each zoom and only a live page's frame is scaled, so no browser is ever asked to hold the row at desktop size; a page loading only to be measured is never painted. No page starts loading while the canvas moves — under a finger or a glide; pages already live stay while any of them is on screen, so a page sliding away under a swipe never drops to its stand-in, and the live set catches up once it rests. A touch device runs no page live: its canvas is a board of pictures (a page with none yet shows its name on its colour). A desktop page drawn small is still held at its full size by a phone's browser, every layer of it at the screen's density, and that memory isn't given back when one page is swapped for the next; a few picks in, the browser closes the tab. A frame's cost follows its height, so there a page is worked in a screen tall, in the Desktop preview, and the canvas is for seeing the pages side by side.

### Pages in a release
- **The list.** Pages opens on the release's pages, under "In ‹release›" in the release's accent: changed (New, Removed), commented on, or added by hand. Every other page follows under Other pages. Outside a release there is one list.
- **Adding and taking out.** On hover (always, on touch) a + on another page's row adds it to the release; a − on a page added by hand takes it out. A page the release changed or was commented on stays: it has no −. Both show at once; the commit follows, and a refusal puts the row back and says why.

### (h) The block editor
The content editor's body, and next every place words are edited: formatted text, never syntax (`text-views.md`).
- **Reading.** Body 14/24, drawn at the touch scale like the rest of the overlay (17.5pt on a phone), a 68ch measure (`typography.md`, `layout.md`). An `h2` is a section: 36px above it, 6px below, so what it holds reads as one group; an `h3` takes 21px above, an `h4` 15px. Nested list items hang 22px per level on a 1px `--rule-c` guide.
- **Selection bar.** One bar on every screen, floating by the selection. With a pointer it fades in above the selection, below it when the selection is near the top; on touch it sits just below the selection, since the system's edit menu takes the space above (`edit-menus.md`): Turn into (a pop-up button opening the house menu, the current type checked, its ⌥⌘ shortcut beside it — `pop-up-buttons.md`), Bold, Italic, Link. It is one tab stop: the arrows, Home and End move along it, Escape goes back to the text, and ⌥F10 (or ⌃F5) reaches it from the text; while focus is on it the selection holds (`keyboards.md › Full Keyboard Access`). On touch its controls are 35.2px, 44pt at the touch scale, and the + stays in the gutter beside an empty line. The same bar will serve inline edit on the page. ⌘B, ⌘I, ⌘K, ⌘Z and ⇧⌘Z do what they say (`keyboards.md`, `undo-and-redo.md`).
- **Blocks.** A + in the gutter beside an empty line (tip "Add a block  /"), and `/` typed there, open the block menu: icon, name, and the Markdown that makes it, mono and `--muted` (`menus.md`). Arrow keys move, Return picks, Escape closes; the active row carries an accent ring as well as its fill, so it shows under Increase Contrast, and the text field names it to VoiceOver (`aria-activedescendant`). A pick is announced. Labels are Title Case: Text, Heading, Subheading, Small heading, Bulleted list, Numbered list, Quote, Code, Divider. The + appears without motion; under Reduce Motion the menu fades.
- **Column.** The writing column is centred at 68ch with even margins, the left one holding the + (`layout.md`).
- **Images.** An image block shows the image at the column's width, its alt text beneath in `--muted`; tapped, it is picked with the accent ring like any block the editor can't type into.
- **Kept as written.** What the editor can't show yet sits in a lifted card: its kind in mono caps, its source below.

### (i) An entry's fields
Above the body, each field is the control its value calls for (read on Apple's site 2026-12-10: `token-fields`, `toggles`, `pickers`, `pop-up-buttons`, `text-fields`).
- **Text** grows with its words; a `required` empty one says so in its placeholder. A declaration's description sits under the field in `--faint` at the small size.
- **True or false** is a switch on the label's row, the label saying what it turns on (`toggles.md`: a switch in a row, its context the label; the knob moves, so state isn't colour alone).
- **A date** is the platform's date field; **a number** a text field with the decimal keypad. Both, and a choice, stop at 240px: a short value doesn't get a full-width box.
- **A choice** is a pop-up button opening the house menu, the current value checked, None first unless required (`pop-up-buttons.md`, `pickers.md`: a short list is a menu, not a picker).
- **A list or a reference** is a token field (`token-fields.md`): each item a token filled like the primary button (`--accent` under `--accent-ink`: what a field holds stands out from the field; one the site no longer has is outlined instead) with its own remove button (18px, 24px on touch, inside the field's 44pt row), a box after them, and suggestions under the box while it has focus. Return or a comma makes a token of typed words; Backspace in an empty box takes the last one; arrows move through suggestions, the active one filled; Escape clears. A list with fixed options, and a reference, only take what they offer. A reference shows the entry's title and stores its id or slug; one the site no longer has shows as written, mono and `--muted`. Suggestions for a free list are what the collection's other entries hold, most used first, so a tag is picked before it is typed again differently.

## 4. Across every piece
- **Sentence case**. Every button, title, tab, menu item, heading, tooltip and label capitalises only its first word: "Mark all as read", "Discard all", "Review release", "Sign in with a passkey" — a deliberate step off Apple's platform convention, which title-cases menus and buttons (`menus.md › Labels`), for the casual, approachable tone `offering-help.md` gives sentence case, the tone of a web app over someone else's site. Proper names keep their capitals wherever they fall: Claude, Claude Code, Outboard, Outboard, MCP, GitHub, QA, Face ID, a release's or a person's name, a page's title. So does the name of a panel the dock opens, used as a place — Inbox, Chat, Settings, Agents, Users, Prompts — as in "Back to Inbox": a back button names the screen by its title. An agent's buttons on a review card follow the rule too (the MCP `review` tool says so). Copy inside a sentence quotes a command by its label: “Check for problems”.
- **Escape** closes one layer at a time, innermost first: the mention list, a menu or popover, the composer (discarding the draft), a dialog, then Commenting mode (`keyboards.md › Standard keyboard shortcuts`).
- **Focus** moves only when the person acts. Fields get a ring and rows get a highlight (`focus-and-selection.md`).
- **Shortcuts.** Few, Command-based, and never a standard one like ⌘C, ⌘F or ⌘Z (`keyboards.md`; `› Custom keyboard shortcuts`).
- **Screen readers.** Icon-only controls are named by their tooltip text. A polite live region announces new comments (`voiceover.md › Descriptions`, `› Navigation`).
- **Motion.** None on frequent actions (`motion.md › Providing feedback`). Under Reduce Motion, slides become fades (`accessibility.md › Cognitive`).
- **Dark mode.** Follow the system, not the host site. Shadows hardly show on dark backgrounds, so keep every `--hud-line` (`dark-mode.md › Mobile`).
- **iOS keyboard.** Use `visualViewport` to keep the composer visible (`virtual-keyboards.md › Mobile`).

## 5. Do not
- Use glass, blur, or a dark HUD-style panel (`panels.md › HUD-style panels`).
- Show popovers on compact widths, or stack sheets (`popovers.md › Mobile`; `sheets.md`).
- Put information only in a hover tooltip (`offering-help.md › Desktop`).
- Show state through color alone (`color.md › Inclusive color`).
- Put white text on the dark `--accent`, or on peer colors 3, 4, 6 or 8.
- Confirm actions that can be undone, or make Delete the default (`alerts.md`).
- Add an appearance toggle (`dark-mode.md`).
- Use text under 11px on touch or 10px on desktop (`typography.md › Ensuring legibility`).
