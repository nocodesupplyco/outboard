# Changelog

What changed in `@nocodesupplyco/outboard`, newest first. While Outboard
is 0.x, a minor version (0.1 to 0.2) may change a file format, an option
or a route; this file says so when one does.

## 0.1.10 (unreleased)

- Page settings on every page. The pencil in Pages now shows on every
  page, not only those with content, and opens what the page doesn't
  show: its name in Outboard, title, description and social image (shown
  as a picture you can replace by upload). A save goes into the page's own
  code: its HTML file's head, or the one place its Astro or Next route
  file says the old value; what Outboard can't find it hands to the agent
  in the release's chat. "Ask for a setting" asks the agent for a control
  of your own (a switch that hides a section, a choice of layout): it
  declares it in the page's settings file, `outboard/pages/<path>.json`,
  which the page's code reads, and it appears in the list, saved at once
  from then on. A page with content opens one editor: its page settings
  first, then its content. New: `POST /outboard/api/page-image`, entry ids
  `page:<path>`, the field kind `image`, `group` on a field.
- The dock can be minimized. Settings › Appearance › Dock (Open or
  Minimized) or the H key puts everything away but the release you are
  in, which stays as a small tab against the window's edge; one press on
  it opens the dock again. The closed dock also minimizes when its grip is
  dragged down, and on a phone when it is swiped down by any part that
  isn't a button. Every theme has its own: the release's selector on the
  bottom edge (Harbor, Ledger, Capsule), the mark on Rail's side, a small
  round in Dial's corner, a tab under the top edge for Banner. Kept in
  the browser, like the layout. Pins stay on the page while it is
  minimized.
- Settings by asking. For someone who manages Outboard, the built-in
  agent now sets up and changes Outboard's own settings when asked in
  any message: agents and their instructions, tasks with their words and
  schedule, skills, Outboard's prompts and the theme. It goes through
  the same checked saves Settings uses, in a commit under its own name,
  and a new task belongs to whoever asked. Settings has a new first row,
  "Ask an agent", that opens the chat with the agent named and an
  "Outboard settings" chip in the message box; a message sent with it
  is marked Settings in the chat (`about: "settings"` on its thread). People, roles
  and `outboard/mods/` stay out of its reach; nobody else's request gets
  the tools; and a task's own run never changes settings.
- The content check. Outboard notices how a site's Markdown entries are
  written and says so in the Inbox: HTML that doesn't close, pictures
  with no description, markup left over from another editor (Webflow,
  WordPress, Squarespace, Word, Google Docs), bodies kept as HTML, and
  blocks the content editor keeps as written. One item a kind, with the
  entries it is about, "Fix with Claude" to hand it to the agent,
  Explain, and a link to the new guideline, `docs/content-formatting.md`.
  It runs once a week for the whole site and when a release is reviewed,
  for the entries that release changed. It never blocks a publish, a
  dismissed item stays dismissed, and a check that finds nothing new
  commits nothing. `outboard doctor` prints the same findings and the MCP
  tool `check_formatting` returns them to an agent. A review item's
  `diff` block takes `show: "sides"` to draw before and after whole.
- One tag everywhere. New, Removed, Undone, a settings row's tag, and now
  a reply's "Question" and a task's "Task" are the same small label: one
  size (a little smaller than before), green, amber or red when the colour
  says something. In a thread it sits at the end of the reply's top row,
  level with the menu, so a name and its time read the same on every
  reply; when the row is short of room, "Edited" gives way before the
  name does. The classes are `tag` with `tag--ok`, `tag--warn` and
  `tag--danger`; `nav__tag`, `msg__flag` and `msg__task` are gone, for
  any mod that used them.
- The built-in agent holds up better on a long or interrupted request.
  A run its host stopped and tried again takes its thread back at once
  (it waited ten minutes before), and any run that starts over is told
  what its thread already committed on the draft, so it carries on from
  there. On a long run the oldest tool results are cleared on the
  server (a beta of Anthropic's API, `context-management-2025-06-27`), so
  it stays inside what the model can read. A run that makes one call
  five times in a row, or uses more than three million tokens, stops and
  says so. `read_file` reads a long file in parts, by line, and reads
  the model asks for together run side by side.
- The built-in agent can see why a build failed. On Cloudflare Workers,
  set the optional secret `OUTBOARD_CLOUDFLARE_TOKEN` (a user API token
  with Workers Builds Configuration, Read) and a draft whose build fails
  shows the agent the build's error lines the next time it looks at the
  page, so it fixes what they name. Without the secret nothing changes.
  Not yet tried against a real failed build.
- A request to the built-in agent can be stopped: `PATCH
  /api/threads/<scope>/<n>` with `{ "agent": "stop" }`. A run at work ends
  at its next turn and says so; nothing is committed after a stop. The
  button for it comes with the new status row.
- Each run's record (`agent.timing` on the thread) now also keeps its
  turns, its tokens (`usage`), the tools that failed and how it ended
  (`end`).
- `pnpm eval:agent` measures the built-in agent: 23 requests put to the
  real writer on two small sites, each checked in the files, with the
  time, turns, tokens and cost of each (`packages/outboard/evals/`). It
  needs a writer key and is not part of the tests.
- A comment's bottom row is the thread, like a Slack message's: the
  faces of who replied (two, then +N), the reply count, and after it the
  agent's status ("Claude has a question", "Waiting for Claude") while
  there is one. The status used to share a row with four buttons and push
  them to a second line on a phone. Details (now Metadata), Tags, View
  screenshot and Go to page moved into the comment's ⋯ menu; Metadata and
  Tags open in the menu's place, with a back arrow. The status is set in
  the date stamp's mono.
- A page can have its own name in Outboard. Add `<meta
  name="outboard:label" content="Home">` to a page's head and Pages,
  search, comments and who's here call it that; its `<title>`, the one
  browser tabs and search engines show, stays as it is. A page without
  the tag is named by its title, as before. The built-in agent knows the
  tag, so "call the home page Home in Outboard" no longer means changing
  the title.
- A new site in one click: `templates/cloudflare-astro` and
  `templates/vercel-next` are sites that stand on their own, behind a
  Deploy to Cloudflare and a Deploy with Vercel button in the README. The
  button copies one into a new repository, builds it and puts it online,
  and asks for no keys. `scripts/make-templates.mjs` makes them from the
  starters and the Worker files `deploy cloudflare` writes.
- A deployment needs one secret, its GitHub token. Unset,
  `OUTBOARD_GITHUB_REPO` is the repository the host built from (Vercel
  says; on Cloudflare's Workers Builds an Astro build reads its own
  `origin`), used only where a token or app is set. Unset,
  `OUTBOARD_SECRET` is a key made from the token (HMAC-SHA256): a new
  token then signs everyone out, and setting `OUTBOARD_SECRET` avoids
  that. Unset on Vercel, `OUTBOARD_URL` is the project's production
  address, so a branch's preview there now uses the live Outboard without
  being told; set `OUTBOARD_URL` to choose another.
- A deployment with a repository and no token says so: `/outboard` shows
  "One step left", with the link that makes the token and where the host
  takes it, where it used to fail.
- The first person claims a site nobody can sign in to yet. While
  `users.json` is empty on a deployment with a token, the sign-in page
  asks for a name, an email and the token again, makes them the admin
  (`POST /outboard/api/auth/claim`), names the site's address in
  `outboard.json` when it has none, and offers a passkey. It closes once
  anyone is in `users.json`.
- The content editor shows a body written in HTML as formatted text. A
  Markdown file whose body is a CMS's rich text (`<p>`, `<h2>`, lists,
  quotes, links, bold and italic) opened as a stack of raw "HTML" boxes;
  each plain element is now the paragraph, heading or list it is, and an
  edited or added one is written back as HTML, so the file keeps its
  format and untouched elements stay byte for byte. An element carrying
  more than the editor holds (a class, an embed, a wrapper) is kept as
  written, one block an element however many blank lines it spans, and
  its card says the words it holds in place of its source.
- A picture written in HTML shows as the picture: an `<img>` alone or in
  its wrappers (a `<figure>`, a link, a CMS's own `<div>`s), with its
  `<figcaption>` or alt text beneath it, and its source kept as written.
- An Inbox review item's actions sit in two tiers. What gets it done (an
  item's `agent` actions, the first one primary) and talking it over are
  buttons; Dismiss, a link, "Go to page" and Undo are quiet links beneath
  them. Until someone has replied, the second button is "Explain": it asks
  the item's agent, in the item's own conversation, what the item means
  and what fixing it would change, and to change nothing. After a reply it
  is "Discuss" with the reply count, as before.

## 0.1.9 (2026-12-17)

- Edit mode saves words on a deployed Astro or Next.js site. A built page
  carries no source position, so a save looked only for the page's HTML
  file and answered that it couldn't find the words. It now looks in the
  page's route file, then through the site's templates, and changes the
  words where one element shows them; the element's tag settles several.
  `PATCH /outboard/api/text` takes an optional `tag`.
- In `astro dev`, an element's `data-outboard-src` names its own line and
  column in the `.astro` file again. Astro compiled the component before
  Outboard marked it, so a comment's place, and what an agent was told,
  counted through the compiled code.
- `init` works on a template that ships `outboard.json`: when nobody is in
  `users.json` yet it adds you as the first admin and keeps the settings.
- `init` without `--url` sets `site.url` to the dev address of the
  framework the site is on (Astro 4321, Next.js 3000), not `serve`'s 4400.
- `doctor` says when a site on Netlify or Vercel builds on every commit,
  a comment's included, and gives the `ignore` or `ignoreCommand` line
  that skips a build of Outboard's own files.
- A thread file is a supported read for other tools: the contracts say
  how a breaking change to `outboard-thread/v0.1` will be signalled.

## 0.1.8 (2026-12-16)

- Review release lists a release's changes by what they are, not by
  file: Pages, Content, Media, Styles, Components, and Behind the scenes for code
  and setup, each under a heading that opens and closes it. A change is named as a person would say it (a page by its
  address's last word, an entry by its title, a picture by its file's own
  name), and its file, line counts and commits open from its name. Four or
  more entries of one collection fold into one row, and so do four or
  more media files, with a strip of thumbnails. Code and setup start closed.
  The report's `code` changes carry `group` (`page`, `content`, `media`,
  `style`, `component`, `code`), an optional `note`, `collection`, `bytes` and `url`,
  and `label` no longer starts with "Page", "Component" or "Styles".
- Review release opens on one card about the whole release. A row of
  tiles in the release's colour counts each kind with a word for what
  happened to it (New, Updated, Removed, or Changes for a mix), and a
  tile goes to its group. Up to three tiles share the row evenly; with
  four or more the row scrolls sideways. Resolved comments are the first tile. What still needs doing is a line
  with its button: live changes to bring in (a warning icon and
  "Sync", which was "Bring in live changes"), comments still open
  ("Open", to the Chat panel) and the agent's summary ("Write"). The
  comments tile opens the Chat panel on what's resolved.
- Review release can summarize a release: a button named for the site's
  agent writes two or three sentences on what is in it, from the same
  list of changes, on the writer's quick model. It is written only when
  asked and kept in the browser until the release's changes move. It
  shows to people who edit or publish, on a site with the writer set up.
- Fixed: on a phone, the canvas could still crash the tab after a few
  pages had been picked. A phone's browser holds a desktop page shown
  small at its full size, and doesn't give that memory back when one page
  is swapped for the next. A touch device now holds one desktop page at a
  time, a screen tall: its view menu offers Mobile and Desktop, a saved
  Canvas view opens as Desktop there, and the arrows about Draft step
  through the release's pages. A desktop's canvas is unchanged.
- A draft release with two or more pages shows previous and next arrows
  about a count ("3/6") where its Draft badge was, on the dock's top. They
  step through the release's pages in every view: the page itself, the
  Desktop and Mobile previews, and the canvas, where a step goes to the
  next page's tile. On a page the release doesn't hold, Draft sits between
  the arrows and either one enters the release. The badge is plain Draft
  again while the review is open.
- Fixed: switching to a release that doesn't have the page you were on
  showed its 404. It now opens that release's homepage.
- Fixed: a release listed a page that only a resolved comment named, so a
  page since removed from the release still counted and opened its 404.
- Fixed: going from the canvas to a page it doesn't hold could open the
  canvas again on the page that loaded.
- The page on screen is easier to find in Pages: its row is filled, the
  way the dock marks its open tool, where it was a faint raised card.

## 0.1.7 (2026-12-13)

- Fixed: on a phone, zooming the canvas out until no page was big enough
  to read could crash the tab. With a page on screen still to be measured,
  the canvas started loading it, let go of it on the next frame and started
  again, without end: hundreds of page loads a second. A page loading to be
  measured now stays until it has loaded, and a phone waits a moment
  between one such page and the next.
- Fixed: signing in from a release went to the wrong domain on a site
  whose canonical address isn't where Outboard runs yet (an Astro `site`
  of `https://www.example.com` while the site is still on staging).
  `OUTBOARD_URL` now wins over the framework's `site` and outboard.json's
  `site.url` for sign-in, handoffs, passkeys and origin checks.
- A release built before releases had their own address now says so on
  the sign-in page, where it used to redirect in a loop.
- `doctor` says when a wildcard route is still on the site's Worker in
  Cloudflare. Taking a route out of `wrangler.jsonc` and deploying doesn't
  delete it: delete it in the dashboard, under the domain's Workers Routes.
- The dot before a release's name is now Outboard's mark. The release you
  are in carries the mark, in the release's colour; the other releases in
  the menu carry its outer shape alone.

## 0.1.6 (2026-12-13)

- Fixed: releases on your own domain on Cloudflare Workers (0.1.4). With
  the wildcard route on the site's own Worker, its static files answered
  before its code, so a release's address, and every other subdomain the
  route caught, showed the live site's pages with no sign-in. The route
  now belongs to a small router Worker with no files
  (`@nocodesupplyco/outboard/cloudflare/router`), bound to the site's.
  **If you set this up on 0.1.4 or 0.1.5, take the wildcard route out of
  the site's `wrangler.jsonc`** and follow the new steps in
  `docs/outboard/deploy-cloudflare.md`. The live site is untouched by the
  router: its pages stay static files.
- `doctor` flags a wildcard route on the site's Worker, and
  `OUTBOARD_RELEASE_URL` set with no router.
- Fixed: `deploy cloudflare` on a site that is already set up took the
  checked-out branch for the live one. It now reads the live branch from
  the site's own `wrangler.jsonc` (`OUTBOARD_DEFAULT_BRANCH`) or Astro
  config first, and no longer shows git's own error when a checkout has no
  `origin/HEAD`.
- Fixed: `deploy cloudflare --dry-run` said it would add Cloudflare's
  adapter to an Astro config that already has it. It now says only what
  would change.
- `doctor` also asks whether a name under your domain answers over https
  when `OUTBOARD_RELEASE_URL` is set.
- The repository's README has a "Put it online" section: the Cloudflare
  commands, the agent skill, releases on your own domain and where other
  hosts are covered.
- The packages' `bin` paths are written the way npm keeps them, so a
  publish no longer warns that one "was invalid and removed".
- Single sign-on with Cloudflare Access (Google, or any provider Access
  offers) on Cloudflare Workers, from two variables and no code:
  `OUTBOARD_ACCESS_TEAM_DOMAIN` and `OUTBOARD_ACCESS_AUD`. Outboard
  verifies the token Access signs and never trusts the plain email header.
  The person must still be in `users.json`; passkeys and sign-in links
  keep working beside it. `OUTBOARD_ACCESS_LABEL` names the provider on
  the button (`Google`: "Continue with Google").
- New route `GET /outboard/sso` and option `sso`: the sign-in page's
  **Continue with single sign-on** button. It turns who `identity` names
  into Outboard's own session, so single sign-on also carries to the
  site's pages and a release's preview.
- `withOutboard` takes `identity` in its options, for a provider of your
  own; `cloudflareAccess({ teamDomain, aud })` is exported from
  `@nocodesupplyco/outboard/cloudflare`.
- Fixed: on a Cloudflare Worker (0.1.4), when a new instance's first
  request was a page or an Outboard call, Outboard was made before it had
  seen the Worker's bindings, so that instance ran agent work in the
  request instead of its Workflow and read the site's pages over the
  network instead of from its assets.

## 0.1.5 (2026-12-13)

- `npx @nocodesupplyco/outboard deploy cloudflare` puts an Astro site and
  Outboard on a Cloudflare Worker: it writes the Worker's files, makes
  `OUTBOARD_SECRET` and sets it on the Worker without showing it, deploys
  with wrangler's own sign-in, and prints your sign-in link. The GitHub
  token is made from a filled-in link and typed hidden. `--builds`
  connects the Worker to its repository through Cloudflare's API. It adds
  no dependency. Not yet run against a live Cloudflare account end to
  end: the files it writes build and bundle, and the Workers Builds call
  follows Cloudflare's published API.
- `doctor` checks hosting too: the Worker's settings in the site's folder
  and what the live site answers (`--url` for a site on any host), each
  problem with its fix.
- The package ships a skill for coding agents,
  `skills/deploy/SKILL.md`, and the `AGENTS.md` that `init` writes points
  to it: "put this site online" is a request an agent can carry out,
  leaving a person the sign-ins.
- The Cloudflare guide says which adapter it is for: `@astrojs/cloudflare`
  14. Version 15 reads `cloudflare.config.ts` in place of `wrangler.jsonc`.

## 0.1.4 (2026-12-13)

- On Cloudflare Workers, a release can open on your own domain
  (`https://outboard-spring-pricing.example.com`) instead of `workers.dev`:
  a proxied wildcard DNS record, the route `*.example.com/*` and
  `OUTBOARD_RELEASE_URL`. `withOutboard` on the live Worker passes the
  address on to the release's build; the lock, sign-in and copied links
  use it. Steps: `docs/outboard/deploy-cloudflare.md`.

## 0.1.3 (2026-12-12)

- Fixed: on a phone, adding a second page to the canvas could crash the
  tab. The canvas ran two full-length desktop pages at once there, each
  loading every image on it, which is more memory than a phone gives a
  tab. A phone now runs one page at a time: the one being looked at.

## 0.1.2 (2026-12-12)

- Fixed: a publish's progress sat at "Waiting for the site to start
  building… 32%" for the whole build when the GitHub token can't read the
  host's checks (a fine-grained token can't). It now moves on to "Building
  the live site", timed against the last publish, until the live site
  serves the change.
- A publish made from a draft's preview takes you back to the live site as
  soon as it is live, without waiting for the next look.

## 0.1.1 (2026-12-12)

The first release published by this repository's own workflow, through
npm's trusted publishing.

- `npm create outboard` sets Outboard up in one step: it finds the kind of
  site (Astro, Next.js, plain HTML or anything else), asks for your email,
  installs the package, runs `init` and adds Outboard to the site's config.
- Fixed: a Next.js site whose config is `next.config.ts` could not load
  `@nocodesupplyco/outboard/next`.

## 0.1.0 (2026-12-11)

The first public release.

- Comments pinned to elements or selected words on the live site, with
  screenshots, mentions, tags and an inbox.
- Edit mode for words in place, and a content editor for sites that keep
  structured content as files.
- Releases as drafts with their own previews, a view of what changed in
  plain words, a content check and Publish.
- Roles: who edits, what an agent may change for them, who publishes.
- Agents by @mention: a built-in agent (needs `@anthropic-ai/sdk` and a
  key) or any MCP client, at `/outboard/mcp`.
- Sign-in with passkeys, links an admin copies, or emailed links.
- Bindings for Astro 7, Next.js 16, plain HTML or any server through
  `serve`, and Cloudflare Workers.
- Storage in the local git checkout for development, or in the site's
  GitHub repository for a hosted site.
- Six themes, ten base values, and mods in `outboard/mods/`.
