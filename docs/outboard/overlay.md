# The overlay, for contributors

How the app people see is put together, and the choices behind it. Read
[`design-brief.md`](design-brief.md) before changing anything here, and
[`contracts.md`](contracts.md) for the formats and routes it talks to.
The source is `packages/outboard/src/overlay`.

## Build, test, pack

```sh
pnpm --filter @nocodesupplyco/outboard build      # tsc, then esbuild for the loader and overlay
pnpm --filter @nocodesupplyco/outboard test       # vitest: temp git repos, every route, MCP raw + SDK conformance
pnpm --filter @nocodesupplyco/outboard typecheck
```

In this repository Outboard uses its sibling packages
(`@nocodesupplyco/outboard-data`, `@nocodesupplyco/outboard-models`,
`@nocodesupplyco/outboard-validator`) from the workspace.
`pnpm --filter @nocodesupplyco/outboard run pack:npm` stages the package
npm installs, in `packages/outboard/.pack/`: those packages travel inside
it under `dist/vendor/`, and its dependencies are the third-party ones it
really needs. The publish workflow packs and publishes from there.

## What the browser loads

`dist/loader.js` (under 1 KB gzipped) is on every page. It loads the
overlay only for a signed-in browser (the `outboard_on=1` cookie);
anonymous visitors load nothing else. The overlay (`dist/overlay.js` and
`dist/overlay-<hash>.js` chunks) is React 19 in one Shadow DOM under
`<outboard-app>`, built as ES modules. Settings, the entry editor, the
canvas, the device preview and Move mode are chunks loaded when their view
opens. The screenshot rasteriser is its own file, `dist/capture.js`.

## The pieces

Two pieces of chrome over the site, both in one shadow root on
`<outboard-app>` (tokens on `:host`, px sizes, a reset inside; nothing global,
nothing styled on the host page): the **pill** (bottom centre: Comment ↔
Commenting or Edit ↔ Editing, a ▾ of modes with QA…, the view — Mobile,
Desktop or Canvas — then chat, pages, search and the bell) and the **sidebar**
(release switcher, who else is here, content, settings; the head's search
bar, by `#3`, `@name` or text, sort and tag filters; Open, with agents'
work in it, and Resolved behind a check beside search; cards; the chat's message field; a thread in the card list's place — or, in
its content view, the navigator and the entry editor, or the release
view). The command
palette and the new-page canvas float over the site.

| Module (`src/overlay/`) | Does |
|---|---|
| `index.tsx` | Mounts the host, the shadow root, the font, and React; skips the split-mode frame |
| `app.tsx` | Picks the layout, hosts the split frame, the pill, sidebar, composer, modals, live region, Escape |
| `api.ts` · `actions.ts` | The HTTP client; the ETag poll (5 s while visible, at once after a mutation), every mutation, deep links, copy link, notifications (derived with the server's `deriveNotifications`) |
| `store.ts` · `prefs.ts` | One `useSyncExternalStore` store; what this browser remembers (layout, side, sizes, read notifications) |
| `anchor.ts` | Pure DOM: unique selector, text fingerprint, source (`data-outboard-src`, then `data-astro-source-*`) and field (`data-outboard-field`), click offset; re-anchoring by selector → text → source |
| `pagelayer.tsx` | Hit-testing with the overlay excluded, the click capture, keyboard targeting (↑ ↓ ← → Return), the hover outline, pins and the draft pin, re-anchoring on load/resize/mutation, orphans |
| `quote.ts` · `selection.tsx` | Comments on selected words: the quote from a selection and finding it again; the Comment button below a selection, ⌘⌥M |
| `composer.tsx` · `mention-field.tsx` · `mentions.ts` | The pin composer (popover; a sheet on phones), the @mention field and its matching |
| `pill.tsx` · `sidebar.tsx` · `panel-tools.tsx` · `card.tsx` · `thread.tsx` | The chrome |
| `ui/primitives.tsx` · `ui/icons.tsx` · `layers.ts` | Menus, tooltips, dialogs, placement; the icon set (16 grid, 1.5 stroke); Escape stack, focus trap, media queries |
| `palette.tsx` | ⌘K: actions, drafts, pages, content, and everywhere the words appear; the new page's path |
| `newpage.tsx` | The new-page canvas's composer, then the request's progress until the page exists |
| `content.tsx` | The sidebar's content view: the navigator, and the entry editor (a page as a document; fields; claims; assets) |
| `editmode.tsx` | Edit mode: annotated text edited in place, one field per save |
| `release.tsx` | The release view: changes in words, the content check, Publish; a thread's own changes |
| `qa.tsx` | QA: check this page or the release; findings become comments |
| `presence.tsx` · `peers.tsx` | Who else is here, on the dock's top; the outline on a field someone else is typing in |
| `merge.ts` | Two people's edits to one entry, merged field by field and paragraph by paragraph |
| `capture.ts` · `capture-entry.ts` | Screenshots: the rasteriser is its own file (`dist/capture.js`), loaded when someone starts commenting |

**Screenshots.** Three DOM rasterisers were compared with Playwright on the
bakery page and the Mast pricing page, scrolled, with sticky and fixed
elements: `html2canvas-pro` places fixed and sticky elements but re-implements
CSS and dropped the Mast cards' backgrounds and shadows; `html-to-image`
re-wrapped text and, like `modern-screenshot`, drew fixed and sticky elements
where they sit at scroll 0. `modern-screenshot` renders through the browser
itself (an SVG foreignObject) and was otherwise pixel-faithful, so it is the
one used, with a small correction: before cloning, each fixed or sticky
element is measured and its clone placed where the person saw it. Output is
WebP at 0.8, at the device pixel ratio up to 1600 px wide; the overlay's host,
the split frame and Astro's dev toolbar are left out; a failed or slow capture
posts the comment without a picture. The comment's pin (and its area) is
drawn into the picture where it points, in the colours the person saw, and
the picture is of the window at the moment of the click, moved to hold the
pin if it would fall outside.

**Split mode.** The sidebar docks beside the site, and the site renders in a
same-origin iframe of the current URL next to it. The alternative — shrinking
the page with a margin on the root — was rejected: the site's media queries
still see the full window (so the layout overflows instead of reflowing),
fixed and sticky headers still span under the sidebar, and it means styling
the host page. The frame gives a true narrower viewport and touches nothing.
The trade-offs: entering split loads the page a second time (state such as
an open menu is not carried over), the top document stays loaded underneath,
the top URL follows the frame's navigation with `history.replaceState`, and
leaving split after navigating in the frame loads that page for real. Split
needs the site to keep 768 px; narrower windows float, and phones (≤ 600 px
wide or ≤ 500 px tall) always get the bottom sheet.

**Device preview**. The pill's third tool shows the site as the
device this browser isn't, in the same frame: on a desktop, a 390 × 844
phone whose left, right and bottom edges drag it out to a larger phone or a
tablet, with a size bar above it to pick a common device or type a width
and height; on a phone, a 1440 × 900 desktop shrunk to fit, which pinches,
pans and double-taps between fit and 100%. Comments, pins and Edit mode
work inside it, and a comment opened from a card, a link or a notification
shows at the size it was made at. It checks layout, not the device: hover,
pointer and user-agent checks stay the browser's own.

**Canvas**. The Pages panel's canvas toggle lays the
release's pages (outside a release, the pages it lists) side by side, each
a desktop at its full length, tops aligned, on a surface that pans and
zooms. A page is a picture until it's large enough to read, then the page
itself, in a frame as tall as the page with its viewport heights kept a
desktop window's; at most four run at once (two on a phone). Pictures and
lengths are remembered in the browser, so the row opens at once; each page
loads once per visit, in the background, for a fresh one. Click a page to
work in it: comments, pins and Edit mode work there as on the site. In a
release the row ends in Add a Page.

**A release's pages**. Pages lists the release's pages first: those
it changed, those commented on in it, and those added by hand (+ on any
other page's row; − takes a hand-added one out). They're what the canvas
shows. Agents have `release_pages` to list them and to add or take out
pages.

**Chat**. The pill's Chat opens the release's chat: pinned comments
and messages pinned to nothing in one list, oldest first, opening at the
newest, with a message field at its foot (the thread's reply box, its
button Post). A message is a thread with no anchor on the active release;
@mention an agent to hand it anything — a change, a question, or a new
page, which it gives a path and builds as Search › New Page would.

Keyboard: Escape closes one layer at a time (mention list, menu or popover,
composer — its words kept —, dialog, then Commenting); menus take the arrow
keys, Home/End and type-to-select; dialogs trap focus and return it; the pill
is a toolbar navigated with ← →; the floating panel's grip moves it with
← → (side) and ↑ ↓, its edges and the split band resize with the arrows.


## The inbox and review items

Notifications read like an inbox: a row opens the item in full —
what it's about, the words in full, what changed (the release view's word
diff), and Open Comment and Go to Page — with the newer and older ones a
chevron away.

Agents put anything else up for review the same way: `post_review` over
MCP posts a **review item** — a typed thread with blocks (text, quote,
word diff, list, facts, a release's changes) and actions (ask the agent to
do it, dismiss, go to a page or a comment, a link). Choosing an `agent`
action posts its ask as you, which queues the agent on the item like any
comment; the item's comments are its conversation. Nothing about a type is
built in: a type no one registered reads by its blocks, and
`registerReviewType(type, { label, icon, Detail })` (`src/overlay/inbox.tsx`)
gives one its own word, icon or detail.

Outboard posts some itself. The content check (`docs/content-formatting.md`)
files what it notices about how entries are written as review items like
any agent's: one a kind, "Fix with Claude" first, then Explain, with the
guideline and the way out as quiet links. Its HTML item shows a line
before and after whole (a diff block with `show: "sides"`), since a word
diff of a change of format reads as noise.

