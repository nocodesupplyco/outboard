# Outboard — contracts

The formats and interfaces the Outboard server, the overlay, and agents share.
Each piece is built to them; this document is amended first when the code
proves something wrong.

## 1. Files in the repo

Outboard's home is `outboard/` at the repository root (`OUTBOARD_ROOT`
overrides; the corpus, when there is one, is `outboard/content/` beside it). Every file
has a `$schema` and is pretty-printed JSON with a trailing newline.

### `outboard.json` — settings (optional; defaults apply)

```json
{
  "$schema": "outboard/v0.1",
  "site": { "name": "Meridian", "url": "http://localhost:4321", "logo": { "light": "/logo.svg", "dark": "/logo-dark.svg" } },
  "agents": [
    { "id": "claude", "name": "Claude", "context": "Words first: change the corpus, and leave layout to @designer.", "skills": [] }
  ],
  "roles": {
    "admin":     { "label": "Admin" },
    "editor":    { "label": "Editor" },
    "commenter": { "label": "Commenter" }
  },
  "tags": ["copy", "design", "bug", "seo", "a11y", "content", "layout"],
  "prompts": { "qa": "You proofread web pages. List only clear spelling mistakes…" },
  "theme": { "color": { "hue": 250, "saturation": 0.8 }, "radius": { "base": "6px" } },
  "tasks": [{ "id": "weekly-audit", "name": "Weekly audit", "prompt": "Read every page…", "agent": "claude" }]
}
```

Defaults: one agent `claude`/"Claude"; the three roles above; the tag list
above. `site.logo`, a path on the site or an https URL, or one for
each scheme as `{ light, dark }`, heads the sign-in page; anything else is
dropped. `siteSettings` holds what the site's own Settings pages
saved, by page id, each plain JSON of at most 16 KB (at most 40 pages):
words and choices, never a key. A role's permissions (§7) default from the role of the same name,
else a commenter's; an agent may also set `runtime` and `model` (§7),
and `avatar`, its face: one of Outboard's beings by Lucide name
(`AGENT_ICONS` in `server/types.ts` — bot, cat, panda, ghost and the
rest), drawn on the agent's colour, or its own picture in `avatars/`
beside users.json, named `<id>-<hash>.<webp|png>` as a person's is.
An agent may also set `tokensFrom`, an ISO time: every key minted for it
before then is refused. An optional `formerly` lists the handles
an agent had before, as a person's does in users.json: an admin
edits an agent's handle in Settings, the old one joins `formerly` in the
same commit, and it stays that agent's — no person and no other agent may
take it, though the agent can take it back. Every record that names an old
handle reads as the agent now (a comment's author, its mentions and `@old`
in its words, a thread's `agent.id`, a review action's `agent`); a key
minted under an old handle still works, as the agent it is now; a task
naming it is moved in the same commit; and a picture keeps the file name
it was saved under. An agent's `context` is its own role; the site's rules for every agent
are its root instructions, below. `skills` names the site's
skills it keeps to; empty (or naming none there is) reads them all.

### Instructions and skills — the repository's own

Outboard keeps no instructions of its own: it reads and edits the files
every coding agent already reads, at the repository's root.

- **Instructions**: `AGENTS.md`, else `CLAUDE.md` — read by an agent
  before every request. A first save from Settings writes `AGENTS.md`;
  `outboard init` writes one when neither exists.
- **Skills**: `.claude/skills/<name>/SKILL.md`, then
  `.agents/skills/<name>/SKILL.md` (the first found wins a name) — the
  Agent Skills format: frontmatter with `name` (the folder's, lowercase
  and hyphens) and `description` (when to use it), then the
  instructions; other keys and files beside it are kept. Settings writes
  new ones under `.claude/skills`.

They are read on the branch being worked — a release's or General
updates' draft — so a change to one is made on a draft and published
with it.
Unset, or a name Outboard doesn't draw, is the robot.

`tasks` are work an agent does from saved words, edited in
Settings › Tasks by a role with `manage`: each has an `id` (lowercase
words and hyphens, unique, up to 40), a `name` (up to 60), the `prompt`
(up to 8,000 characters) and the `agent` it asks; at most 24. A run is a
message in the active release's chat (§6), `@<agent> <prompt>`, from
whoever ran it, so their role decides what it may change; the thread
carries `task: { id, name }`. Fields Settings doesn't show are kept as
written. Outboard's own prompts (`prompts`) show in the same page as the
built-in tasks.

A task may carry a `schedule`: `{ every: "day", at, tz }`,
`{ every: "week", days, at, tz }` (`days` any of 0–6, Sunday first),
`{ every: "month", date, at, tz }` (`date` 1–28) or `{ once:
"YYYY-MM-DDTHH:MM", tz }`, with `at` as `HH:MM` and `tz` an IANA zone;
times are the zone's wall clock, so 9:00 stays 9:00 across daylight
saving. A repeating one may add `interval` (2–52: every other day, every
2 weeks, every 3 months), and has a `start` (`YYYY-MM-DD` in its zone):
nothing runs before it, and an interval counts from it (every other week
from the week of the first run on or after it; weeks run Monday to
Sunday). A start left out, or already past when the schedule is set, is
that day; one left out on a later save keeps the one it had. Beside it the server
writes `owner`, the handle of whoever made the task, kept for good,
and `since`, when the schedule was last set; a client never sets
either. `paused: true` turns a task off: its schedule or trigger
stays saved and nothing runs on its own (Run now still does); turning it
back on sets `since` to then, so slots and events while it was off are
skipped. A scheduled run is a message
in General updates (scope `main`) from its `owner`, so the owner's role
bounds it, and its thread carries `task: { id, name, slot }`, the slot's
ISO time. Nothing else records a run: a slot is due when it is the
newest at or before now, after `since`, and no thread in General updates
has filled it. A missed slot runs once, late; earlier ones are skipped.
A schedule that doesn't parse leaves the task to Run now.
Instead of a schedule a task may carry `on`, the trigger it
follows: `{ event, agent? }`, `event` one of `agent-done` (an agent
finishes a request; `agent`, needed, names whose), `comment` (a
person starts a thread, pinned or in a chat),
`draft-created` and `draft-published`. Never both: a
save with both is refused. `owner` and `since` are written as for a
schedule, and an event from before `since` is not answered. A thread's
events are answered in that thread, as the owner's reply carrying
`task: { id, name, event }` on the comment, once per event: once per
finished request (counted from the last person's word, so checkers that
follow the same agent never answer each other), once per comment.
Tasks owed in one thread take turns in the order they're
listed, as a thread has one agent at a time, and a follow-up leaves a
resolved thread resolved. A draft's events open a message in that
draft's chat (`draft-created`) or in General updates (`draft-published`)
whose thread carries `task: { id, name, event, draft: { slug, name } }`.
Nothing else records a run. An agent's reply with state `done` that
mentions another agent hands that agent the thread: it is queued
next with the same `requestedBy` and `allow`, at most three times after
one word from a person or a task. An agent's reply that mentions a person
notifies them as a mention. An agent renamed in Settings has its @ in
roles, task prompts and prompts rewritten in the same save; other former
handles are read through, as in a thread.
`prompts` holds the writer's instructions where the site changed
them: `qa` (QA's proofreading, §7) and `tagging` (the auto-tagger). Each
is the judgement only; Outboard adds the reply's format after it.
`qaDescription` is the line the QA sheet shows people about what a
check looks for, edited on QA's page beside its prompt; it names no agent. Unset, or
the same as Outboard's, follows the default. Settings in the overlay edits
`agents` (name, handle, `context` as "Instructions", `avatar` as its
face; the other fields are kept) and `prompts`, one commit to this file per save, as the person, on
the branch settings are read from (the deployment's; locally the
checked-out one).

`theme.name` picks the theme the dock is drawn in: one of
Outboard's six (`harbor`, the default, `rail`, `dial`, `banner`, `ledger`,
`capsule`) or one a site's mods add (`defineTheme`, packages/outboard/THEMES.md);
lowercase letters, digits and dashes. A name the overlay doesn't know draws
Harbor. It is the site's theme, for anyone who hasn't picked their own: a
person's pick is `theme` on their entry in users.json, and their settings
for each theme `themeSettings` (`PUT /outboard/api/me`), so both
follow them across devices. A theme's own settings are each person's, a copy kept in their browser
(`outboard.prefs` › `themeSettings`), never in this file.

`theme` sets Outboard's look from ten base values; every other
colour, size, corner and gap in the overlay and on the sign-in page is
computed from them (`server/theme.ts`). Each is optional, and each is also
a CSS custom property a site may set on the `outboard-app` element, which
wins over this file:

| Key | Custom property | Default | Accepts |
| --- | --- | --- | --- |
| `color.hue` | `--outboard-color-hue` | `162` | 0–360: the live site's hue; the ten release colours turn with it |
| `color.saturation` | `--outboard-color-saturation` | `1` | 0–2, a multiplier: 0 is greyscale |
| `color.light` | `--outboard-color-light` | `#f0eee6` | a colour: the light end of the neutrals |
| `color.dark` | `--outboard-color-dark` | `#1d1c1a` | a colour: the dark end |
| `color.scheme` | `--outboard-color-scheme` | `auto` | `auto` (the system's), `light`, `dark` |
| `font.primary` | `--outboard-font-primary` | Geist | a font-family list: every word |
| `font.accent` | `--outboard-font-accent` | Geist Mono | a font-family list: data details |
| `font.size` | `--outboard-font-size` | `12px` | px, at most 24: the body; the two smaller sizes follow |
| `radius.base` | `--outboard-radius-base` | `4px` | px, at most 24: a control's corner; outer corners nest from it |
| `space.unit` | `--outboard-space-unit` | `3px` | px, at most 12: every gap and padding is a multiple |

A value that doesn't parse is dropped with a warning and the default
holds. The state colours (ok, warn, danger) and the person colours keep
their hues, because they carry meaning; a release keeps its slot name
(`clay`, `amber`…) when the wheel turns.

### `users.json` — who can sign in

```json
{
  "$schema": "outboard-users/v0.1",
  "users": [
    { "email": "cobie@example.com", "name": "Cobie Moss", "handle": "cobie", "role": "admin" }
  ]
}
```

`handle` is the @mention name (lowercase `[a-z0-9-]+`, unique, and never an
agent id). Emails compare case-insensitively. An optional `tokensFrom` (an
ISO time) revokes everything issued to the person before it: sessions,
copied sign-in links and MCP keys (§3, §5). An optional
`avatar` names their picture in `avatars/` beside this file
(`<handle>-<hash>.webp|png`). Optional `passkeys` are their saved
passkeys' public keys (§3 Auth). An optional `muted` lists the
kinds of notification they turned off (`mention`, `question`, `reply`,
`done`, `review`), left out of their Inbox on every device and of
`GET /outboard/api/notifications`. An optional `formerly` lists handles the
person had before: a handle can be edited like a name, and the old
one stays theirs — nobody else, and no agent, may take it, though they can
take it back. Threads and releases keep the handle they were written with;
Outboard reads every record through `formerly`, so a comment's author, its
mentions (in `mentions` and as `@old` in its words), tags, `resolved.by`,
an agent request's `requestedBy`, a review's `to` and `decided.by`, and a
release's `createdBy`, `published`, `deleted` and `publishes` all name the
person's current handle — in the API, the overlay and over MCP. A thread's
file takes the new handle when someone next changes it; nothing is
rewritten in bulk. Settings edits this file: each person their own name,
handle, picture, passkeys and notifications (`PUT /outboard/api/me`), an
admin everyone (Users; a renamed entry is sent with `was`, its handle
before, so it keeps its passkeys, picture, `tokensFrom` and
`sessionsEnded`). An optional `sessionsEnded` lists sessions the person
signed out of: `[{ id, until }]`, each a session's `sid` and when
it would have expired, dropped once that passes; at most 20, and a
sign-out past that sets `tokensFrom` instead.

### `threads/<scope>/<n>.json` — one thread

`scope` is a release slug, or `main` for general feedback. `n` is the thread's
number within its scope: 1, 2, 3… — the next is max+1.

```json
{
  "$schema": "outboard-thread/v0.1",
  "id": "main/3",
  "scope": "main",
  "number": 3,
  "page": { "path": "/pricing", "title": "Pricing — Meridian" },
  "anchor": {
    "selector": "main > section:nth-of-type(2) > h2",
    "text": "Plans for every team",
    "source": { "file": "src/pages/pricing.astro", "line": 42, "column": 7 },
    "field": { "entry": "pages/pricing", "path": "b.plans.title" },
    "offset": { "x": 0.31, "y": 0.5 },
    "tag": "h2",
    "classes": ["k-section__title"],
    "quote": { "exact": "every team", "prefix": "Plans for ", "suffix": "" }
  },
  "meta": {
    "url": "http://localhost:4321/pricing",
    "viewport": { "width": 390, "height": 844, "dpr": 3 },
    "scroll": { "x": 0, "y": 812 },
    "browser": "Safari 18 · iOS",
    "colorScheme": "light",
    "problems": [
      { "kind": "image", "text": "http://localhost:4321/team.png?sig=[redacted]", "status": 404 },
      { "kind": "error", "text": "Uncaught TypeError: plan is undefined", "stack": "TypeError: plan is undefined\n    at http://localhost:4321/pricing.js:12:9", "count": 2 }
    ]
  },
  "screenshot": "3.webp",
  "tags": [{ "name": "copy", "by": "agent" }],
  "comments": [
    {
      "id": "c1",
      "author": "cobie",
      "body": "@claude make this say \"Plans that grow with you\"",
      "mentions": ["claude"],
      "at": "2026-10-04T15:02:11.000Z"
    },
    {
      "id": "c2",
      "author": "claude",
      "kind": "agent",
      "body": "Changed the plans heading in `pages/pricing` to “Plans that grow with you”.",
      "attachments": ["3.c2.webp"],
      "at": "2026-10-04T15:04:40.000Z"
    }
  ],
  "agent": { "id": "claude", "state": "done", "requestedBy": "cobie", "requestedAt": "…", "updatedAt": "…" },
  "resolved": null
}
```

- `agent.passed`, when present, is the id of the newest reply
  that named no agent and that the agent's follower found nothing
  to do in; the thread shows "Seen by" the agent under it.
- `agent.said`, when present, lists the replies made while the built-in
  agent's run was at work, by people whose role lets them ask for what
  that run may change. The run reads each at its next turn and before
  its own reply, so a correction changes the work under way; such a
  reply queues no second request, and the agent's status line stays
  under it. A run's start empties the list.
- `anchor.source` comes from the nearest `data-outboard-src="file:line:column"`
  (Outboard's Astro integration adds it in dev), else Astro's
  `data-astro-source-file` / `-loc`.
- `anchor.quote` is present when the comment is on selected words:
  the W3C Web Annotation TextQuoteSelector over the element's text with
  whitespace collapsed — `exact` (≤1000 characters) and up to 32
  characters of `prefix` and `suffix` to tell repeats apart. The element is
  the nearest one holding the whole selection; the pin sits at the end of
  the words and they are highlighted (the CSS Custom Highlight API, no
  change to the site's DOM). When the words are gone — often because the
  comment's request was done — the pin falls back to the element.
- `anchor.area` is present when the comment is on part of the element:
  `{ x, y, w, h }`, the box dragged out as fractions of the
  element's width and height, clipped to it. The element is the smallest one
  holding the whole box; `offset` is the box's top-right corner, where the
  pin sits. All four numbers or none: half an area is refused.
- `anchor.ink` is present on a drawn comment, only with `area`:
  each stroke its points as x, y pairs, fractions of the area's width and
  height (three decimals, clamped to 0–1). At most 24 strokes of 200
  points; more is refused, and marks with no area are dropped. The area is
  the box round the marks; the page and the comment's picture draw the
  marks in red in place of the box.
- `anchor` is `null` for an unpinned thread: a new-page request, or a
  message in the release's chat — any unpinned thread that is not
  the first; its `page` is the page it was posted from.
  Every anchor field but `selector` and `offset` is optional.
- `comments[].author` is a user handle or an agent id. `kind` is absent for a
  person, `"agent"` for an agent's reply, `"question"` for an agent asking
  the people in the thread, `"system"` for an event line. Nothing writes
  one now; older threads may hold one.
- `agent` is `null` until a comment mentions an agent. `state`:
  `queued` → `working` → `done` | `question`. A new mention of the agent on
  the thread sets it back to `queued`. Once asked, the agent follows the
  thread: a person's later reply that names no agent sets it back
  to `queued` too when the reply asks for something — more work, a change
  to what it did, an answer to its question — and leaves it as it is when
  the reply thanks, chats or speaks to someone else. The writer decides,
  after the reply is saved (`<Agent> picks up a reply on #n`, as the
  person); without one a keyword rule decides inline. Never while it is
  `queued` or `working`, and never for a role whose `agent` is `none`.
- The built-in agent's final reply sets `agent.timing`, the run's record:
  `{ queued, queue?, ms, steps: [{ step, ms, tokens?, failed? }], turns, usage, end }` — milliseconds from the
  request to the run's start (of which `queue` is the time the run spent on
  a host's queue, from `sent` to its consumer), from the start to the reply, and each step
  in order: `model` (a turn, with the tokens it wrote), a tool by name
  (`failed: true` when it answered with an error),
  `wait: before picture`, `wait: preview build`, `capture` and `after
  picture`. `turns` counts the model's turns; `usage` is the run's tokens,
  `{ input, cacheRead, cacheWrite, output }`; `end` is how it ended: `done`
  or `question` with a reply of its own, else `refusal`, `turns` (40 by
  default), `budget` (three million tokens by default), `loop` (one call
  made five times in a row), `context` (the conversation outgrew the
  model), `error`, or `stopped`. It is kept until the next run replaces it.
- `PATCH /api/threads/<scope>/<n>` with `{ "agent": "stop" }` stops the
  agent's request, for anyone whose role may ask an agent. One not yet
  started is over at once (`done`); one at work gets `agent.stopped`
  (`{ by, at }`), and its run ends at its next turn with a reply saying
  so, asking once more before any write so no commit follows a stop. A
  tool already running finishes. The mark is cleared when a run starts.
- `agent.run` names the run that has a `working` thread, where its host
  names runs (a dispatched job, by when it was sent): the same run, tried
  again after its host stopped it, takes the thread back at once; any
  other waits until it has been `working` for ten minutes.
- A run is told what its thread's requests already committed on the
  draft (the commits whose subject ends `(#n)`), so one that starts
  over carries on from them.
- `edited` on a comment is when its author last changed its words;
  absent if never. Only the author edits, never an agent's reply;
  an edit that adds an agent's mention queues it as a new mention would.
- `resolved` is `null` or `{ "by": handle, "at": iso }`. A person's reply on a
  resolved thread reopens it (`resolved` back to `null`).
- `tags[].by` is `"agent"` for an auto-tag, else the handle of the person who
  added it. Names are lowercase `[a-z0-9-]`, at most 32 characters.
- Attachments and the screenshot are files beside the thread, named
  `<n>.<ext>` and `<n>.<commentId>.<ext>`, where `<ext>` is `webp` or `png`
  — whichever the image is (checked by its bytes; at most 2 MB). The
  thread's screenshot shows its pin, drawn where it points. Files a
  person attaches are `<n>.<commentId>.<name>.<ext>`: `<name>` the
  picked file's stem as `[A-Za-z0-9_-]` (a repeat gets `-2`), `<ext>` one
  of the kept types (`attachments.ts`: pictures, PDF, CSV and text, Office
  and iWork documents, zip, video — MP4, MOV, WebM — and audio — MP3,
  M4A, WAV, OGG); at most 6 a comment, 10 MB each, 20 MB
  together, a picture checked by its bytes.

- `review` is present on a **review item**: something an agent puts
  in front of people to review — a finding, a proposal — posted with MCP `post_review` (§5). It is pinned to
  nothing; its first comment is the agent's own words (`kind: "agent"`);
  its comments are the conversation about it. It is not a chat message and
  reads in the inbox, not the chat.

  ```ts
  review: {
    type: string;            // namespaced: "seo.finding", "content.proposal"
    title: string;           // ≤200
    key?: string;            // the poster's id: posting it again updates the open item
    to?: string[];           // handles and role names; absent: everyone
    blocks: (                // the detail, in order (≤40)
      | { kind: "text"; text }                 // the comments' light Markdown
      | { kind: "quote"; text; cite? }
      | { kind: "diff"; label?; before; after; show?: "sides" } // a word diff; `sides`: each whole, as written
      | { kind: "list"; items: string[] }
      | { kind: "facts"; items: { label; value }[] }
      | { kind: "changes"; scope; thread? }    // a release's (or one request's) changes, live
    )[];
    actions: (               // buttons, primary first (≤6; labels unique)
      | { kind: "agent"; label; ask; agent? }  // decides: posts `@agent ask` as the person, which queues it
      | { kind: "dismiss"; label? }            // decides: resolves the item ("Dismiss")
      | { kind: "page"; path; label? }         // "Go to page"
      | { kind: "thread"; thread; label? }     // "Open comment"
      | { kind: "link"; href; label }          // http(s), a new tab
    )[];
    data?: object;           // what a type's own renderer reads; stored, never read (≤20,000 chars)
    decided?: { by, at, label } | null;
  }
  ```

  Outboard posts review items of its own, as the site's first agent:
  the **content check** (`docs/content-formatting.md`), type
  `content.check`, one item a kind of finding with the key
  `content-check:<kind>` (`unbalanced`, `alt`, `leftover`, `html-body`,
  `as-written`). It runs once a week for the whole site in `main`, and
  when a release's review is read, for the entries that release changed,
  in the release's scope. An open item is updated in place and resolved
  when its finding is gone; one a person dismissed or resolved is never
  raised again in that scope; one an agent was asked to fix is left alone
  while the agent works. A check that finds nothing new commits nothing,
  and no finding is part of the publish check.

  Undoing a decision (`action: null`, §3) reopens the item; an ask the agent
  hasn't started is taken back with it, work it started stands.

**A thread's state derives from it; it is never stored.**
Resolved: `resolved` set. Queued: not resolved, and `agent.state` is
`queued` or `working`. Open: everything else. The server's `tabOf` names
all three for agents and MCP; the chat panel shows two lists,
Open (a queued thread included, its status line saying it waits on an
agent) and Resolved, behind the check beside search.
In General updates on a hosted store, a thread resolved before a publish
(the first entry of `releases/main.json › publishes` at or after its
`resolved.at`) went live with it, and one resolved before the
draft's `draftSince` — or while it is null, nothing in draft — is live
already: either way it leaves the lists for the history under
Resolved. That is derived too.

**Reading threads from another tool.** A thread file is a supported
read for an integration (an inbox, a tracker, a Slack feed): read
`threads/` from the repository, or follow the host's push events for
commits that touch it. Outboard sends no webhooks. Read the file's
`$schema` first. Within `outboard-thread/v0.1` fields are only added,
so ignore ones you don't know; a change that removes or renames a field,
or changes what one means, gets a new `$schema` value and a line in the
changelog saying so. Writes go through the HTTP API or MCP, never the
files: the server keeps numbering, commits and mentions in step.

### `releases/<slug>.json` — a release

```json
{
  "$schema": "outboard-release/v0.1",
  "slug": "q1-launch",
  "name": "Q1 launch",
  "branch": "outboard/q1-launch",
  "createdBy": "cobie",
  "createdAt": "…",
  "pr": null,
  "hue": "teal",
  "pages": ["/careers"],
  "order": ["/careers", "/pricing"]
}
```

`order` is the order someone arranged the release's pages in, on
the canvas: paths, any of its pages, at most 200; the list in Pages and
the canvas follows it, and a page not in it comes after, as it would
otherwise. Absent until someone moves a page. Commit: `Arrange the pages
in “Q1 launch”`.

`pages` lists pages added to the release by hand, in the order they were
added: paths, no query or trailing slash, at most 200. A page the
release changed or was commented on is in it whatever `pages` says. General
updates (hosted, where they draft) keep theirs in `releases/main.json`
(`{ "$schema", "slug": "main", "pages", "order", "publishes" }`) on the live branch,
beside their threads. `publishes` is `[{ "by", "at" }]`, oldest first, at
most 500: Publish appends one right after its merge (`Record that “General
updates” published`) and clears `pages` and `order`, so the next draft starts empty.
Commits: `Add /careers to “Q1 launch”`, `Add 3 pages to …`, `Take
/careers out of “Q1 launch”`.

`hue` is the release's colour, picked when it is created: of the ten in
`hues.ts`, the one fewest unpublished releases have. A release
without one draws a hue from its slug.

Committed on the release's own branch when it is created. `main` is the
implicit scope for general feedback and has no file. Publish adds
`"published": { "by", "at" }`; Delete Release adds `"deleted": { "by",
"at" }` — a deleted release leaves every list and can't be chosen,
reviewed or published, and its branch and history stay in the repository.
An undo carries `"undoes": { "slugs": [...], "before": bool }`:
the published releases it takes back off the site, newest first; `before`
when it rolls the site back to before the last of them published.

### Commits

Every mutation is one commit, authored as the person (`name <email>` from
`users.json`) or the agent (`Claude <claude@outboard.local>`), with a subject a
person can read in `git log`: `Comment #3 on /pricing`, `Reply on #3`,
`Picture for #3` (the agent's after picture, added to its reply),
`Resolve #3`, `Reopen #3`, `Tag #3`, `Delete #3`, `Delete a reply on #3`,
`Claude started on #3`, `New release “Q1 launch”`. A background auto-tag is
its own `Tag #3` commit, authored as the first agent. On the hosted store,
mutations by the same author that wait behind another write to the same
branch land as one commit, their subjects joined with `; ` so every `#n`
stays on the first line; a lone mutation never waits to be joined.
A GitHub rate limit is a 503 with `Retry-After`, nothing saved;
a pause of 3 s or less is waited out once inside the request.

## 2. The store

```ts
interface RepoStore {
  currentBranch(): Promise<string>;                        // local: HEAD; github: the deployment's branch
  defaultBranch(): Promise<string>;                        // where scope `main` lives
  read(branch: string, path: string): Promise<Uint8Array | null>;
  prefetch?(branch: string, paths: string[]): Promise<void>; // hosted: many files ahead of their reads, best effort
  prefetchAcross?(files: { branch: string; path: string }[]): Promise<void>; // hosted: one file from each of several branches, one round trip
  list(branch: string, dir: string): Promise<string[]>;    // file names directly under dir
  commit(branch: string, changes: { path: string; content: Uint8Array | null }[],
         message: string, author: { name: string; email: string }): Promise<void>;
  branches(prefix: string): Promise<string[]>;
  createBranch(name: string, from: string): Promise<void>;
  switchTo?(branch: string): Promise<void>;                // local only: refuses on a dirty tree
  dirty?(ignore?: string[]): Promise<string[]>;            // local only: tracked paths with changes, outside `ignore`
  version?(branch: string, dir: string): Promise<string | null>; // cheap change token for a dir (ETags, caching)
  head?(branch: string, opts?: { fresh?: boolean }): Promise<string | null>; // the branch's head commit: a token for every commit; `fresh` skips the kept listing
  tree(branch: string, dir: string): Promise<string[]>;    // every file under dir ("" = all), repo-relative (§7)
  ids?(branch: string, dir: string): Promise<Map<string, string> | null>; // every file under dir → its content id (blob sha); null when it can't say cheaply (a checked-out tree)
  mergeBase(base: string, head: string): Promise<string>;  // a revision read/list/tree accept (§7)
  changes(base: string, head: string): Promise<ChangedFile[]>;
  log(base: string, head: string): Promise<StoreLogEntry[]>;
  merge(from: string, into: string, message: string, author): Promise<void>;
  proposals?: { find(head), open(head, base, title, body), merge(number, message), close?(number) }; // hosted only (§7; close: Delete Release)
  preview?(branch: string): Promise<Preview | null>;      // hosted only: the branch's preview build (§7)
  build?(sha: string, branch: string): Promise<CommitBuild | null>; // hosted only: one commit's build, timed
  buildLog?(branch: string): Promise<string | null>;      // hosted only: a failed build's error lines, when the host gives them (§7)
}
```

Paths are repo-relative. Local backend: git CLI; when `branch` is checked out
it writes the working tree and commits only the given paths
(`git commit --only`); otherwise it commits with a temporary index and moves
the ref with compare-and-swap (a lost swap is a 409, nothing saved). Writes
are serialised per repo. A change may carry `was`, the file as the writer
read it (`null`: absent); the commit is then made only while the branch
holds exactly that, else `StoreChangedError` (a `StoreConflictError`, with
`paths`) and nothing is saved. The hosted store compares git blob
ids, and when the branch moved between its head and its ref update it
builds the commit again on the new head, up to four tries, checking `was`
there. Reads of the checked-out branch read the working
tree (so a hand edit to `users.json` applies at once); other branches read
the ref. In local mode the active release is the checked-out branch: scope =
`main` unless an `outboard/<slug>` release branch is checked out. The default
branch is the `defaultBranch` option, else the branch checked out when the
store first asks (unless that is a release branch — then origin/HEAD, `main`,
or `master`). `outboard.json` and `users.json` are read from the checked-out
branch, falling back to the default branch.

## 3. HTTP API

Base path `/outboard` (configurable). JSON in and out; errors are
`{ "error": "…" }` with a 4xx/5xx status. Every `/outboard/api/*` route but
sign-in needs the session cookie.

| Method · path | Body / query | Returns |
|---|---|---|
| `GET /outboard` | `?next=` | The sign-in page (HTML) |
| `POST /outboard/api/auth/start` | `{ email, next }` | `{ ok: true, devLink? }` — `devLink` only when no mailer is set up and the request is local; 503 when a mailer is set up, the request isn't local and neither `site.url` nor `OUTBOARD_URL` names an address to point the link at |
| `GET /outboard/auth/callback` | `?token=&next=` | Sets cookies, 303 to `next` |
| `POST /outboard/api/auth/signout` | `{ next? }` | Clears cookies, and ends the session: its `sid` goes in the person's `sessionsEnded`, one commit as them, made after the answer. `{ ok: true, then? }` — `then` when the session was handed here from another deployment (its `from`; a release's preview from the live site): that deployment's sign-out address, for the browser to go to |
| `GET /outboard/auth/signout` | `?token=` | The other half: with a signout token `{ typ: "signout", email, aud, back, exp }` (one minute, only at the origin `aud` names) ends this deployment's session when it is that person's, and 303s to `back` — the page they signed out on, `next` at the deployment that asked. Any other token: 303 to the sign-in page, nothing ended |
| `POST /outboard/api/auth/claim` | `{ name, email, code, next }` | The first person on a deployment that keeps everything in GitHub with a token, while `users.json` holds nobody: `code` is that token (`OUTBOARD_GITHUB_TOKEN`), compared in constant time. Writes them to `users.json` with a role that manages, and the address asked at to `site.url` when it names none or a local one; `{ ok, then }`, `then` a sign-in link's path good for 15 minutes — 409 once anyone is in `users.json` or where no token stands, 403 for another token, 429 after ten tries in 15 minutes |
| `POST /outboard/api/auth/invite` | `{ token }` | Sets cookies; `{ ok, passkeys }` (how many they have) — 401 for a link no longer valid |
| `POST /outboard/api/auth/passkey/options` | — | `{ publicKey }`: `navigator.credentials.get` options, binary as base64url; sets `outboard_challenge` |
| `POST /outboard/api/auth/passkey` | `{ credential: { id, clientDataJSON, authenticatorData, signature }, next }` | Sets cookies; `{ ok, next }` — 400 without the challenge, 401 for a passkey Outboard doesn't know or a signature that doesn't hold |
| `POST /outboard/api/passkeys/options` | — | Signed in: `{ publicKey }`, `navigator.credentials.create` options; sets `outboard_challenge` |
| `POST /outboard/api/passkeys` | `{ name, credential: { id, clientDataJSON, authenticatorData, publicKey, alg } }` | `{ passkeys: [{ id, name, added }] }`, one commit to users.json as them |
| `DELETE /outboard/api/passkeys/:id` | — | `{ passkeys }`, one commit |
| `POST /outboard/api/users/:handle/link` | `{ send? }` | Admin: `{ link, expires }`, a sign-in link for them, on the site's address (409 with none, unless local); with `send: true`, Outboard's mailer emails it and answers `{ sent, expires }` (409 with no mailer, 502 if the send fails) |
| `POST /outboard/api/users/:handle/signout` | — | Admin: sets their `tokensFrom` to now, one commit |
| `GET /outboard/api/build` | — | `{ branch, commit, onRequest? }` — the branch and commit this deployment was built from (or `null`), no session needed; `onRequest: true` on a draft's preview that renders its pages from the branch's corpus as it is now |
| `GET /outboard/api/live` | `?from=<the build's commit>`; `If-None-Match` | `LiveChanges` — `{ version, entries: [{ id, before, after, build? }], code }`: every entry, global and claim the active draft changed since `from`, as `EntryDoc`s (null where it is new or gone; assets left to the build; `build: true` where the entry changed in what its document doesn't hold — a block's attribute, a binding — so only its build shows it), and whether files outside the corpus changed too. ETag by `from` and the draft's head, kept server-side for every viewer; 304 when nothing changed. Signed in; 404 when `from` can't be compared |
| `GET /outboard/api/session` | — | `{ user, users, agents, tags, roles, site, qaDescription, scope, release, releases, mail? }` — `qaDescription` is the QA sheet's line; `user` carries my email and my passkeys (`{ id, name, added }`), `users` never do; `agents` are `{ id, name, runtime, avatar? }`; `theme` is outboard.json's, when set; no agent key rides along (`POST /outboard/api/agents/:id/token`); `mail` (admins only) is whether Outboard can email someone their sign-in link |
| `GET /outboard/api/threads` | `?scope=` (default: active) | `{ scope, threads: Thread[] }`, with an `ETag`; `If-None-Match` → 304 |
| `POST /outboard/api/tasks/tick` | — | `{ opened: string[] }`, the threads of the scheduled runs it started. It also starts the weekly content check when one is due. Public: no one signs in, and it only starts what's due, so a host's cron or any timer may call it; a cross-origin call is refused |
| `POST /outboard/api/tasks/:id/run` | `{ page?, meta? }` | The run's `Thread`, 201: the task's words as a chat message on the active scope from the caller, mentioning its agent, `task` set. 403 for a role whose mentions trigger nothing; 404 for no such task; 409 when its agent is gone |
| `POST /outboard/api/threads` | `{ page, anchor, meta, body, screenshot? (data URL, image/webp or png), files? ([{ name, data (base64) }]), scope? (default: active), request? (§6) }` — `body` may be empty when `files` aren't, or when `anchor` and `screenshot` are (a pick from the chat's box) | `Thread`, 201 |
| `POST /outboard/api/threads/:scope/:n/comments` | `{ body, files?, ref? ({ page, anchor }: what the reply points at, kept on the comment as `ref`; its screenshot goes as the last of `files`) }` — `body` may be empty with `files` or `ref` | `Thread` |
| `PATCH /outboard/api/threads/:scope/:n` | `{ resolved?: boolean, tags?: string[] }` | `Thread` |
| `POST /outboard/api/threads/:scope/:n/review` | `{ action: label \| null }` | `Thread`: a review item decided by one of its `agent` or `dismiss` actions, or undone; 409 when it is already decided or has no such action |
| `DELETE /outboard/api/threads/:scope/:n` | — | `{ ok: true }` (author or admin) |
| `PATCH /outboard/api/threads/:scope/:n/comments/:id` | `{ body }` | `Thread`: the comment's words changed and marked `edited` (its author only; files stay), one commit `Edit a comment on #n` |
| `DELETE /outboard/api/threads/:scope/:n/comments/:id` | — | `Thread` (author or admin); deleting the first comment deletes the thread and returns `{ ok: true, deleted: true }` |
| `GET /outboard/api/files/:scope/:name` | `?download` forces a download | A thread's file: pictures, PDFs, text (as `text/plain`), video and audio inline, the rest as a download under its attached name; sandboxed but for a PDF. Video and audio answer a `Range` (206) |
| `GET /outboard/api/releases` | — | `{ active, releases }` |
| `POST /outboard/api/releases` | `{ name }` | The release, 201 (local: branch created from the default branch and switched to; 409 and nothing created while the tree has uncommitted changes outside the Outboard root) |
| `POST /outboard/api/releases/:slug/activate` | — | `{ active }` (`main` returns to general feedback) |
| `POST /outboard/api/presence` | `{ tab, page, title?, scope, state: "viewing" \| "commenting" \| "editing" }` or `{ tab, leaving: true }` | `{ people: Present[] }` — everyone with a beat in the last 30s, one per person, newest first |
| `GET /outboard/api/notifications` | `?since=` | `{ items: Notification[] }` |
| `POST /outboard/api/connect` | — | `{ url, token, command }`: a person token (§5) for me, and the `claude mcp add` command that uses it |
| `POST /outboard/api/agents/:id/token` | — | Admin: `{ url, token, command, expires }`, a key for that agent (§5) on the active scope, 90 days; 404 for no such agent |
| `POST /outboard/api/agents/:id/revoke` | — | Admin: sets the agent's `tokensFrom` in outboard.json to now, one commit `Settings: end @<id>’s keys` |
| `GET /outboard/api/users` | — | `{ users: { email, name, handle, role, avatar? }[] }` — a role with `manage` only |
| `PUT /outboard/api/users` | `{ users }` | The list as saved: handles and emails unique, a handle never an agent's, roles named in outboard.json, someone left with `manage`; `tokensFrom` and `avatar` kept by handle |
| `PUT /outboard/api/me` | `{ name?, handle?, avatar?: data URL (WebP or PNG) \| null, theme?: string \| null, themeSettings?: Record<string, Record<string, string>> }` | `{ user }`: my name, handle, picture, theme or its settings (`theme: null` goes back to the site's) changed — the picture at `avatars/<handle>-<hash>.<type>`, the old one deleted in the same commit |
| `GET /outboard/api/avatars/:file` | — | A person's picture, cached for good (its name is its content) |
| `GET /outboard/api/settings` | — | `{ agents: AgentConfig[], prompts: { qa, qaDescription, tagging }: { value, default, custom }, theme: Theme, tasks: TaskConfig[], siteSettings: Record<string, unknown> }` — anyone signed in |
| `GET /outboard/api/skills` | — | `{ instructions: { path, text, exists }, skills: { id, title, path, description, body }[] }` on the active draft — anyone signed in |
| `PUT /outboard/api/skills/instructions` | `{ text }` | The skills, after one commit as the caller to the instructions file on the active draft; a role with `manage` only (403 otherwise) |
| `POST /outboard/api/skills` · `PUT`/`DELETE /outboard/api/skills/:id` | `{ name, description, body }` · `{ description, body }` | Add (`id` from the name; 409 when taken), change or delete a skill (its folder, in both places) — one commit as the caller on the active draft, `manage` only; 400 without a description or instructions |
| `PUT /outboard/api/settings` | `{ agents?: AgentConfig[], prompts?: { qa?: string \| null, qaDescription?: string \| null, tagging?: string \| null }, theme?: Theme \| null, tasks?: TaskConfig[], siteSettings?: Record<string, unknown \| null> }` | The settings as saved; `siteSettings` sets each page's value named and `null` clears one, the others kept; `tasks` replaces the list whole, a task's `schedule` or `on` left out keeps it and `null` takes it away, a new one makes the caller its `owner` for good and a new or changed schedule or trigger, or a task turned back on (`paused` false), sets `since` to now; a role with `manage` only (403 otherwise). Agents: at least one, at most 12, handles unique and never a person's (now or before); a renamed agent is sent with `was`, its handle before, so it keeps its keys, picture, models and `tokensFrom`, and its old handle joins `formerly`; an agent's `avatar` left out keeps its face, `""` or `null` puts the robot back, and a data URL (WebP or PNG) is saved as its picture under `avatars/` in the same commit, a picture no agent shows any more deleted in it; a prompt's `null` or empty puts Outboard's back; `theme` replaces the colour, radius and space values (only those differing from the defaults are written; `null` puts Outboard's back), keeps `theme.font` and `theme.name`, and refuses a `font` (fonts are set in code); `theme: { name }` alone picks the theme and keeps every token as written, `"harbor"` or `null` writing no name; 400 with the reason otherwise |
| `POST /outboard/mcp` | JSON-RPC 2.0 | MCP (§5) |
| `GET /outboard/live.js` | — | The instant layer's swaps for a page with no overlay: `window.__outboardShowLive(entries)` → whether all of them show |
| `GET /outboard/overlay.js` | `?v=<version>` | The overlay bundle; asked for by its version (the start of its SHA-256, which the served loader names), it is cached for good |
| `GET /outboard/overlay-<hash>.js` | — | A chunk of the overlay (an ES module), named by its content and cached for good: the ones `overlay.js` imports before it runs, which the loader preloads, and one per lazy view |
| `GET /outboard/loader.js` | — | The loader (§4) |
| `GET /outboard/fonts/Geist-latin.woff2`, `GET /outboard/fonts/GeistMono-latin.woff2` | — | The overlay's fonts, with CORS |

`Notification = { id, kind: "mention" | "question" | "reply" | "done" | "review", thread: id, by, at, excerpt }`
— derived from threads (main plus the active scope): comments that mention
me, agent questions and results on threads I started or am in (the latest
agent comment on a `done` thread is `done`, earlier ones `reply`), replies to
threads I started, and review items (§1) addressed to me, my role or
everyone — their first comment, `review`. `id` is `<thread id>#<comment id>`; newest first, at most
50. Read state is per browser (`localStorage`), not committed.

Every response Outboard makes carries `X-Robots-Tag: noindex`.

Mutating routes (`POST`, `PATCH`, `DELETE` under `/outboard/api/`) require
`Content-Type: application/json` (else 415; a `DELETE` carries no body and
no type) and, when the browser sends an
`Origin`, the request's own origin or the site's (else 403). Path params are
validated: a scope is `[a-z0-9][a-z0-9-]*`, `n` a positive integer, a file
name `<n>[.<commentId>].webp|png`.

### Presence

Who is in Outboard right now is **never committed**: each open tab beats
every ~10s (and at once on a mode change), the server keeps the beats in
memory and forgets a tab 30s after its last one or when it leaves
(`pagehide`, a keepalive request). `Present = { handle, name, page,
title?, scope, state, where?, at }`. A beat may carry `at: { field?,
src?, entry? }` — where the tab is typing: a field's `data-outboard-field`,
an element's `data-outboard-src` on a site without a corpus, or an entry
open in the content editor (each at most 300 characters); it comes back as
`where`, and a beat without it clears it. While someone else shares
the tab's page and release, or its open entry, the tab beats every 2.5s and
at once when it starts or stops typing in a field. An agent counts as present while a thread's
`agent.state` is `working` — derived from threads, not beaten. One process
holds the board, which is the local and self-hosted case; a serverless
deploy puts a shared store behind `PresenceBoard`.

### Auth

- Magic-link token: `base64url(JSON {typ: "link", email, next, exp}) + "." +
  base64url(HMAC-SHA256)`, 15 minutes. Session cookie `outboard_session`: the same
  shape, `{typ: "session", email, iat, exp, sid}` with a 30-day `exp` and a
  random `sid` (sign-out ends that one session, `sessionsEnded`),
  `HttpOnly; SameSite=Lax; Path=/` (+ `Secure` over https). `typ` keeps one
  kind of token from passing as another. The callback redirects to the
  token's `next` (a same-site path only); a bad or expired token 303s to
  `/outboard?error=expired`. A session whose email left `users.json` is refused.
- `auth/start` answers `{ ok: true }` for an unknown email too (no account
  enumeration), and allows five links per address per 15 minutes (429).
- A request is **local** only on a developer's machine, which the adapter
  states — `dev: true`: the Astro integration under `astro dev`, Next's
  route handlers under `next dev`, `outboard serve` listening on
  loopback; never guessed from the Host a request names — and
  then only from a loopback client when the host knows it, and with no
  header a proxy adds (`Forwarded`, `X-Forwarded-*`, `X-Real-IP`,
  `CF-Connecting-IP`). A local request gets links on its own
  origin. Any other gets every link — emailed or an admin's copy — on
  `site.url`, else `OUTBOARD_URL`; with neither, Outboard makes none.
  The address a request names is believed for the site's own pages
  (search's crawl, new pages, the built-in agent's runs) only when it is
  local, the site names none, or it is one of the site's own addresses;
  otherwise `site.url` stands in.
- `outboard_on=1` — not HttpOnly, no secret; tells the loader to load the
  overlay. Cleared on sign-out, and by any 401 to a request that carried a
  session cookie that no longer signs in; the overlay that got that 401
  removes itself, so a signed-out browser shows nothing of Outboard.
- When `outboard.json` or `users.json` can't be read (the repository refuses:
  an expired token, a rate limit), every route answers 503 and the sign-in
  page says Outboard can't sign anyone in — never "no users", which would
  sign everyone out and swallow every sign-in link.
- Secret: `OUTBOARD_SECRET`; without it, a random secret generated once
  into `.outboard/secret` (gitignored).
- Mail is optional: `RESEND_API_KEY` + `OUTBOARD_MAIL_FROM` send
  through Resend's HTTP API, or any `Mailer` passed as `mailer`; otherwise,
  for a local request only, the link is logged to the server console and
  returned as `devLink` — a deployment never logs a link. The
  sign-in page offers email only when the request is local, or a mailer is
  set up and there is a site address to point links at; otherwise it
  offers a passkey and says to ask an admin for a link.
- Request bodies are read once, streamed, and never past a cap:
  32 MB at most, less where a route knows its size (3 MB of JSON, 16 KB
  for OAuth); a declared `Content-Length`
  over it is refused unread, and a stream that passes it stops there.
  413, `{ error }`, on every adapter.
- Copied sign-in link: `{typ: "invite", email, iat, exp}`, 7 days,
  minted by an admin (`POST /outboard/api/users/:handle/link`) or `outboard
  link <email>`. Its `/auth/callback` GET shows a page and sets nothing (a
  chat app's link preview fetches it too); the page's Continue button
  posts it to `/api/auth/invite` for the session, then offers to save a
  passkey. It stops working once its person saves a passkey after it was
  made, or when their `tokensFrom` passes its `iat`.
- Passkeys: WebAuthn on Web Crypto. users.json keeps each person's
  `passkeys: [{ id, key, alg, name, added }]` — the credential id, its SPKI
  public key (base64url), its COSE algorithm (-7 ES256, -8 Ed25519, -257
  RS256), the device it was saved on, when. Public keys, safe in git; at
  most 10 each. The relying party is the host `/outboard` is served at;
  passkeys are discoverable, attestation `none`, user verification
  preferred. A ceremony's challenge rides in `outboard_challenge`, an HttpOnly
  `SameSite=Strict` cookie holding `{typ: "challenge", c, email?, exp}` for
  five minutes, cleared when answered; a save's carries the email and
  never signs anyone in. Checked: the client data's type, challenge and
  origin (this one or the site URL's), the authenticator data's host hash
  and user-present flag, and the signature under the saved key.
- `tokensFrom` on a person: everything issued to them before it is refused
  — sessions (new ones carry `iat`; older ones count from `exp` less 30
  days), sign-in links, MCP keys. Set by Sign out everywhere.
  A session that carries a `sid` listed in `sessionsEnded` is refused too.
- `identity` (an option): who a request is, as an email, from
  something the site trusts — an OAuth or SSO proxy, or the site's own
  sign-in. Asked when there is no Outboard session; the email must be in
  users.json, whose role still decides. A function, so not available in a
  built Astro server (plain data only) — the server, Node, Next and
  Cloudflare entry points take it. On a Worker, `withOutboard`'s
  options take it, and OUTBOARD_ACCESS_TEAM_DOMAIN with OUTBOARD_ACCESS_AUD
  set it to Cloudflare Access's verified token (`cloudflareAccess`).
- `GET /sso?next=` (when `identity` is set): the address a proxy stands
  in front of. The person `identity` names gets a session and a 303 to
  `next`; anyone else a 303 to the sign-in page with `error=stranger`
  (not in users.json) or `error=sso` (nobody named). The `sso` option
  (true, or the provider's name for the button's words; OUTBOARD_ACCESS_LABEL on a Worker)
  puts its button on the sign-in page, at the site's own address only.

### A site's own pages behind Outboard's sign-in

A site can keep pages of its own (a team dashboard, analytics, a report)
for the people who sign in to Outboard, and decide by their role:

```ts
const person = await outboard.whoIs(request); // null for anyone not signed in
if (!person) return Response.redirect(new URL(outboard.signInPath("/team"), request.url), 303);
if (!person.can.manage) return new Response("Admins only", { status: 403 });
```

`whoIs(request)` reads the request's session cookie as Outboard's own routes
do (and `identity`, when set) and returns `{ handle, name, email, role,
can: { edit, publish, manage } }`; `signInPath(next)` is Outboard's sign-in
page, back to `next` (a path on the site) after. It only reads: what the
page shows is the site's, and every change still goes through Outboard's
routes. The page must render on request, never as a static file. In Astro,
`outboard()` from `@nocodesupplyco/outboard/astro/instance` is the site's Outboard; in
Next.js, `whoIs()` and `signInPath()` from `@nocodesupplyco/outboard/next` (a server
component calls `whoIs()` with no request; `examples/starter-next/app/team`).
A site's key for another service (analytics, say) stays in the site's own
route; Outboard never holds it. `outboard.siteSetting(id)` (`siteSetting(id)`
from `@nocodesupplyco/outboard/next`) reads what the site's Settings page `id` saved,
undefined before. When the sign-in page's `next` is one of
`ui.content.gated`'s paths, it names that page: "Sign in to see
Analytics".

## 4. The loader and the overlay

The loader is one small script on every page (an Astro integration injects
it; any HTML site adds `<script src="/outboard/loader.js" defer></script>`). It
loads `/outboard/overlay.js` only when `outboard_on=1` is set, and sends a signed-out
visitor who opens an Outboard link (`#outboard=<scope>/<n>`) to `/outboard?next=…`.
A loader built for a release's branch (`outboard/content/…`: the build's
`deployBranch`, baked in by `servedLoader(base, branch)` where it says
`OUTBOARD_RELEASE_BUILD`) sends every signed-out visitor there, unless a
program drives the browser (`navigator.webdriver`: the agent's pictures),
so a copied address of a release's page signs its teammate in and comes
back to it. It is a way in, not a lock: the preview's pages are
still the host's to serve. Anonymous visitors load nothing else. A page opened with `#outboard=off` (the
release menu's Open live site) loads nothing either, signed in or
not: the loader drops the hash and keeps that tab off for as long as it is
open (`sessionStorage.outboard_off`), until that tab opens `/outboard`. The base path is wherever the loader
was served from (its own `src` minus `/loader.js`), and it hands that to the
overlay as `data-outboard-base` on the overlay's script tag. The loader as
served names the overlay by its version (`overlay.js?v=…`), so a browser
keeps the overlay until a build changes it, and a signed-in loader asks for
`/api/session` while the overlay downloads; the overlay's first session
read takes that answer. It asks for `/api/threads` beside it, with
no scope (the answer names the active one, `{ scope, threads }`), and the
overlay's first poll takes that when it is the session's scope.

A signed-in loader also keeps the page's problems from then on:
the last 50 uncaught errors, unhandled rejections, files that failed to
load and `console.error` calls, in `window.__outboardProblems`. A new thread's
`meta.problems` is what the overlay makes of them when the comment is made,
with resource timing's failed requests and the images that didn't draw:
`{ kind: "error" | "console" | "request" | "image", text, stack?, status?,
type?, count? }`, at most 20, secrets taken out by the overlay and again by
the server. Only agents read them; the UI doesn't show them.

The overlay is ES modules: the loader adds it as
`<script type="module">` and, beside it, a `<link rel="modulepreload">` for
each chunk `overlay.js` imports before it runs (the build writes their
hashes into the loader), so they download together rather than one after
another. Settings, the entry editor, the canvas, the device preview and Move
mode are chunks of their own, imported when their view first opens and
fetched once the page is idle (not when the browser asks to save data). A
chunk that fails to load shows a Reload message in its place; it never takes
the dock down.

The overlay renders into one shadow root on a host element
`<outboard-app>` appended to `<body>`. Nothing it draws is styled by the site
and nothing it styles leaks out. It never captures its own host in a
screenshot or a hit test.

Deep link: `#outboard=<scope>/<n>` opens the sidebar on that thread and pulses
its pin. `#outboard-pin=<scope>/<n>` — a change's Preview in Review release —
closes the dock and only pulses the pin, if it is on the page.

Commenting:
- a click pins the element;
- a drag over the site's words quotes them;
- a drag from anywhere else, or after holding still for 350 ms, draws an
  area. By touch it's a hold, then a drag;
- with ⌥ held, each drag draws a red stroke on the page; letting
  go of ⌥ opens the comment on the marks: an area round them, with
  `anchor.ink`. Drawing again while that draft is open adds to it.

The pointer shows the mode: a comment pin (its square corner is
the spot) while commenting, a pen with ⌥; in Edit mode a bigger arrow, a
bigger I-beam over text that can change, and with ⌥ an open hand over a
block that can move (a closed one while dragging it). Off, the site keeps
its own cursors, and the overlay's own controls always do.

The draft's pin drags to another spot.

Opening a thread shows the comment's card as the list shows it. Its top row
(number, name, time, ⋯, the resolve check) sits beside Back as the
thread's bar, and the replies follow.

Resolve, reopen and tags show at once; a commit that fails puts the thread
back. So do a new comment and a reply: they show the moment they're
posted, "Sending…" in place of the time, and save in the background; one
that fails to save is taken away and its words come back to the composer
with the reason.

What the browser keeps, never committed: the sidebar's layout, side and
sizes (`localStorage`). A switch to another of the site's deployments
carries them in the link's fragment, `#outboard-prefs=<JSON>`.

On a hosted site, when an agent finishes a request on the page in view,
the page reloads once its deployment serves a newer commit (`GET
/api/build`), with the thread open. It waits while the person is typing or
editing.

### The overlay's pieces

The dock's panels are a list, not code paths: each tool on the pill and the
panel it opens is one entry (`src/overlay/panel-registry.ts`), in the pill's
order. An entry names its handle, its icon and tip, an optional count on the
button, the view kinds it owns, the view its button opens, whether its head
shows (its top level), the head's title, tools and find bar, what Escape
closes, and the body it draws for each view it owns. Outboard's own five
(`chat`, `content`, `search`, `inbox`, `settings`) are registered by
`builtin-panels.tsx` exactly as a site's own will be, so the pill, the
sidebar's head and body, the find bar's query and `togglePanel` read the list
and name no panel. A release's review and Past releases are views of no
panel. Content's sections are already data (`buildSections`); their
ids (`pages`, `c-<collection>`, `globals`, `claims`, `assets`) are the
handles developer config will address.

This is the first of the layers that let a site change Outboard in its own
repository (decided 2026-11-15): the registries; then config, one `ui` key in
`outboard.json` (`ui.tabs`, `ui.content`) parsed by `src/server/ui.ts`; then
extensions in `outboard/mods/`, built into the site's overlay by Outboard's
own esbuild only when that folder exists, against a stable
`@nocodesupplyco/outboard/mods`; then eject, onto an unstable `@nocodesupplyco/outboard/mods/internal`.
The list itself stays internal: a site reaches it through `ui.tabs` and
`defineOutboard`, and an ejected piece through `/internal`. Server extensions (a site's own API routes, MCP tools or
event hooks) are not a layer (decided 2026-11-16): a site that needs them
forks.

**`ui.tabs`** puts the pill's tabs in a site's order, renames them
and leaves some off. Each is a handle or `{ "show", "label" }`:

```json
"ui": { "tabs": ["content", { "show": "chat", "label": "Feedback" }, "inbox", "settings"] }
```

A tab not listed is off the pill, and its panel still opens from wherever
else it does (a notification opens the Inbox, ⌘K opens Search). Settings
always stays, last if unlisted, since it is where this is changed. A label
names the tab everywhere it shows: its tip, the panel's head and label, and
Content's "Back to …". A handle Outboard doesn't know is kept for a panel a
site adds (the extensions step) and skipped until one registers. On a phone
Search is never on the pill. A bad entry is warned once and left
out; with no `ui.tabs`, the pill is Outboard's own.

**A site's own tabs** live in `outboard/mods/index.tsx` (or
`.ts`, `.jsx`, `.js`), written against `@nocodesupplyco/outboard/mods`:

```tsx
import { defineOutboard, Item, useSession } from "@nocodesupplyco/outboard/mods";

function Checklist() {
  const session = useSession();
  return <Item title="Proofread the pricing page" detail={session?.release.name} />;
}

export default defineOutboard({
  tabs: [{ id: "checklist", label: "Launch checklist", Panel: Checklist }],
});
```

- **The API** (`src/mods/index.ts`, stable across minor versions):
  `defineOutboard({ tabs?, css? })`, a tab being `{ id, label, icon?, Panel,
  useBadge? }`; the components `Button`, `Item`, `Section`, `Empty`,
  `Loading`; the hooks `useSession()` (site, the person's handle, name, role
  and `can.edit|publish|manage`, the release showing) and `usePage()` (path,
  title); and the actions `draftMessage(text)` (into the chat's box,
  unsent), `openTab(id)` and `closePanel()`. Nothing in it is a token, a key
  or a request function: every change still goes through Outboard's own
  actions, which the server checks against the person's role.
- **A tab** is a panel like Outboard's own, before Settings unless `ui.tabs`
  places it, its id a handle (`[a-z][a-z0-9-]{0,39}`) that may not be one of
  Outboard's five. Its body is drawn inside an error boundary: a panel that
  throws says so in its place and the dock stays. `css` is added inside the
  overlay's shadow root; Outboard's own classes may change, so a site styles
  its own. On a phone the pill holds four tools; more puts the rest in
  Settings' home, as rows. On a desktop a dock too narrow for them folds the
  last behind ⋯. A tab may set `key`, one letter or digit pressed
  alone outside a field, as Outboard's own have M (Chat, its box focused), P,
  I and S, and the modes C, E and Q; one already taken is left off.
- **The build.** Outboard builds the folder with esbuild (an optional peer
  dependency, needed only by a site with the folder) into one minified ES
  module: `react` and `react/jsx-runtime` are the overlay's own, handed over
  on `globalThis.__outboard`, and `@nocodesupplyco/outboard/mods` is the installed
  package's. `astro dev` and `outboard serve` build on the first ask and
  again after a file in the folder changes; `astro build` emits it beside
  the overlay as `<base>/mods.js`, and a failed build ships the site without
  it. The session's `extension` names its version (the start of its
  SHA-256); the overlay then loads `<base>/mods.js?v=<version>` (immutable).
  The Next.js binding builds it on first ask from the checkout (the
  repository above the app), in dev and on a server that has the folder; a
  host that ships only Next's output (Vercel) needs the folder traced in.
- **Built from the repository only.** Nothing Outboard commits (an edit, an
  agent's run, a discard, a move) may touch `outboard/mods/`: the service
  guards its store's `commit`, and the built-in agent can't write under
  `outboard/` at all. What runs in the overlay is what the site's
  developers committed.

**Eject** takes one of Outboard's own panels into the site's
repository, for a change config and tabs can't make:

```
npx @nocodesupplyco/outboard eject content     # or inbox, settings, thread (the chat's thread view)
npx @nocodesupplyco/outboard doctor [--merge]  # after updating Outboard
```

- `eject` copies Outboard's source for the piece to
  `outboard/mods/ejected/<piece>/<file>.tsx`, its imports of Outboard's other
  modules pointed at `@nocodesupplyco/outboard/mods/internal/<path under src>`, writes an
  `index.tsx` beside it that registers the copy in the panel's place
  (`registerPanel` with the panel's own handle keeps its spot), and imports
  that from `outboard/mods/index.tsx`. The copy as shipped, and the version
  it came from, stay in `.upstream/`.
- `@nocodesupplyco/outboard/mods/internal` is unstable: it offers exactly the names
  Outboard's ejectable pieces import from the overlay's other modules
  (`src/overlay/internal.ts`, generated by `scripts/internal.mjs`), bound to
  the overlay's own instances (one store, one registry). The overlay loads it
  as its own chunk, only for a site whose code imports it (the build's
  version then ends in `i`); a site that ejects nothing pays nothing. Named
  imports only, so the overlay's bundle keeps its tree-shaking. Anything else
  an ejected copy wants, it copies into the folder.
- `doctor` compares each piece's `.upstream/` copy with this install's:
  unchanged, or a diff of what Outboard changed since. `--merge` folds that
  into the site's copy with `git merge-file`, conflicts marked. It names any
  import from internal this version doesn't offer (a build would fail at
  load with the same message).
- Ejected code lives in `outboard/mods/`, so the guard above holds: only
  the repository changes it.

**Beside tabs, `defineOutboard` takes:**

- `settings: [{ id, label, detail?, icon?, Page, everyone? }]` — pages in
  Settings under the site's name, shown to those who manage Outboard (and
  read-only to everyone signed in with `everyone`). `Page` gets `{ value,
  save, canSave }`; `save(v)` is `PUT /outboard/api/settings` with
  `siteSettings: { [id]: v }`. The site's code reads a value with
  `useSiteSetting(id)`. Its rows are found in ⌘K too.
- `commands: [{ id, label, detail?, icon?, keywords?, when?, run }]` — ⌘K
  commands in a section under the site's name; `when()` is asked each time
  the palette opens, `run()` after it closes. A throw hides or flashes.
- `blocks: [{ component, label, description?, icon?, fields?, defaults? }]`
  — block types in the editor's + / menu, each Outboard Data's `embed` block
  (```` ```embed <component> ```` with its props as JSON). `fields` (`text`,
  `longtext`, `number`, `boolean`, `select` with `options`, `link`) edit the
  props in a bar under the block; the site renders the component.

## 5. MCP

Streamable HTTP at `POST /outboard/mcp`, stateless: every request is a JSON-RPC
message and every response plain JSON (`GET` → 405; notifications and
responses → 202; batches refused). Protocol version `2025-06-18` (also
`2025-03-26` and `2024-11-05` when a client asks; anything else is answered
with `2025-06-18`). Auth: `Authorization: Bearer <agent token>` — the §3 token
shape with `{typ: "agent", agent, scope, iat, exp}`; `scope` is a release slug,
`main`, or `*` for every scope (`outboard token --agent <id> [--scope]`,
or an admin's `POST /outboard/api/agents/:id/token`). An agent's key lasts 90
days (one minted before keys carried `exp` counts them from `iat`), and is
refused once its agent leaves outboard.json or the agent's `tokensFrom` is
later than its `iat`.
A tool's failure is a result with `isError: true`, never a JSON-RPC error.
The key's endpoint gives admins the connect command:

```
claude mcp add --transport http outboard-claude <origin>/outboard/mcp --header "Authorization: Bearer <token>"
```

| Tool | Input | Does |
|---|---|---|
| `queue` | `{ scope? }` | Threads waiting on this agent (`queued`, oldest first), as a JSON array (`[]` when empty): thread id, page, url, excerpt, who asked, when, tags, and `request: "page"` for a page request (§6) |
| `get_request` | `{ thread }` | The whole thread; the page URL; the anchor with source file and corpus field; metadata; the branch to commit on; the screenshot as an image content block; `files` people attached (stored name, name, type, author, repository path, branch), pictures, text and an Office file's words following as content, and the Google Docs, Sheets and Slides the comments link to, read as they export |
| `start` | `{ thread }` | `state: working` (no line in the thread) |
| `reply` | `{ thread, body, state: "done" \| "question" \| "progress", options?: string[], screenshot?: { url, selector? } \| { data: base64 }, resolve?: boolean }` | Posts the agent's comment (with an attachment when given); `options` with `question` are two to four answers to choose from, kept on the comment; `done`/`question` set the state; `resolve` with `done` resolves the thread as the agent — only a clear request whose change it saw work |
| `release_pages` | `{ scope?, add?: string[], remove?: string[] }` | The release's pages — changed, commented on, added by hand — after adding or taking out hand-added ones, as the agent. `scope` defaults to the token's |
| `run_qa` | `{ path?, release?: true, scope? }` | §7's QA, the QA sheet's own run, on a page or on every page the release points at; each finding filed as a comment from the agent; the report in words. `scope` defaults to the token's |
| `check_formatting` | `{ scope? }` | The content check (`docs/content-formatting.md`) in words: entries whose body is HTML, pictures with no alt text, another editor's leftover markup, blocks the editor keeps as written and HTML that doesn't close, each with its files. `main` is the whole site, a release's slug the entries it changed; default the token's scope (`main` for `*`). Reads and files nothing |
| `post_review` | `{ type, title, summary?, key?, to?, page?, scope?, blocks?, actions?, data? }` | Puts a review item (§1) in the inbox of the people it's for, as the agent, in `scope` (default: the token's; `main` for `*`). The same `key` again updates its open item, and leaves a decided one alone. When someone takes an `agent` action, the item is queued for the agent like any request, its `review` in `get_request` |
| `capture` | `{ url, selector?, width?, height?, colorScheme? }` | A screenshot (Playwright, when installed) as an image block, in `colorScheme` (light when absent; pass the thread's `meta.colorScheme`). A path resolves against the Outboard server itself when it serves the site (the node adapter), else the site's URL. Only the site's own pages load — the site, this server, the live Outboard, a preview matching `OUTBOARD_PREVIEW_URL` or the host's preview of a draft — and `reply`'s `{ url }` keeps to the same |

Prompt `work_queue`: how to work the queue — read each request, change the
corpus entry first when the element has a field, otherwise the source file,
commit on the named branch, verify (the page, and the corpus validator
whenever the corpus changed), reply with a screenshot. A page
request (§6) is built corpus first, then in the site's own code, section
by section.

### Your AI as a person

The same endpoint takes a person token: the §3 shape with `{typ: "person",
email, iat, exp}` — 90 days when minted by `POST /outboard/api/connect` (the
overlay's Settings → Connect your AI, which sets it up for Claude Code,
Codex, Cursor or any MCP client), an hour when an app gets it
through OAuth (below). It is refused when the email has
left `users.json`, when its `exp` has passed, or when the person's
`tokensFrom` is later than its `iat`. The command names the server `outboard`;
an agent's command names it `outboard-<agent id>`, so both can be added to one
Claude Code.

A person's tools act through the HTTP API (§3, §6, §7), in process, as the
person: each call makes the requests the overlay would, with the same role
checks, the same commits (as the person), agent kicks and records. A
route's refusal is the tool's error, in the route's words. A tool's
`scope` is a release slug or `main`; on a hosted store it rides as the
person's `outboard_release` for that request, and locally a tool that reads
the site's pages (`qa_page`) works on the checked-out scope only.
`initialize` names the person and their role, and how to change words
(the content tools) or anything else (a comment mentioning an agent);
there are no prompts.

| Tool | Input | Does |
|---|---|---|
| `list_threads` | `{ scope?, status?: "open" \| "resolved" \| "all", page?, tag?, query?, mine?, limit?, offset? }` | `{ total, threads }`, newest activity first: id, page, title, open, who started it and when, an excerpt, replies, the last reply, tags, the agent's state, a QA check. Without `scope`: general feedback and every unpublished release. `page` is a path, or a prefix ending in `*`; `mine` is threads I started, replied in or am mentioned in. Default `open`, 50 |
| `get_thread` | `{ thread }` | The whole thread, its branch (to commit a change on), its page URL, its screenshot as an image, and its attached `files` as `get_request` lists them |
| `comment` | `{ page, body, scope?, selector? }` | A new thread on a page (pinned to `selector` when given) |
| `reply` | `{ thread, body }` | A reply; a mention of an agent asks it, as in the overlay |
| `resolve` · `reopen` | `{ threads: string[] }` | Each thread resolved (or reopened), one commit each; says which didn't |
| `tag` | `{ threads: string[], add?: string[], remove?: string[] }` | Tags added and removed, one commit per thread that changed |
| `list_releases` | `{}` | The releases: slug, name, draft or published, who started it, its proposed change, its preview, open threads; and the active scope |
| `create_release` | `{ name }` | A new release (locally, its branch is checked out) |
| `release_changes` | `{ release }` | §7's release view: the changes in plain words, the conversation, the content check |
| `release_pages` | `{ release, add?: string[], remove?: string[] }` | The release's pages, after adding or taking out hand-added ones |
| `publish` | `{ release }` | §7's Publish (its role check and content check) |
| `qa_page` | `{ path?, scope?, release?: true }` | §7's QA on a page, or on every page the release changed; findings are filed as comments |
| `find_content` | `{ query?, scope? }` | With `query` (2+ characters), §6's search hits `{ kind, id, title, path?, snippet }`; without, §6's index (`pages`, `entries`) |
| `read_content` | `{ id, scope? }` | §6's `EntryView` for the entry, `readOnly` when the role can't edit |
| `edit_content` | `{ id, version, scope?, title?, description?, body?, fields?: { path, value: string \| string[] }[], statement?, value?, alt? }` (a list field's `value` is its items) | The entry's doc with only what was given changed (a page: title, description, body; Markdown: fields, body; JSON: fields; a claim: statement, value; an asset: alt), saved through `PUT /api/entries` as one commit by the person; refused for a key its kind doesn't hold, an unknown or non-editable field, a stale `version` (409) |

The content tools work on `scope`'s draft (default `main`: general updates
on a hosted store); locally only on the checked-out one, as `qa_page`.

### OAuth

Outboard is its own OAuth 2.1 authorization server, so an app that connects
with OAuth (Claude's and ChatGPT's custom connectors, any MCP client)
needs only the endpoint's address. Nothing is stored; everything is signed
with Outboard's secret as §3's tokens.

- `/outboard/mcp` without a valid token answers 401 with `WWW-Authenticate:
  Bearer resource_metadata="<origin>/outboard/.well-known/oauth-protected-resource"`.
- `GET /outboard/.well-known/oauth-protected-resource` (also
  `/.well-known/oauth-protected-resource/outboard/mcp`, RFC 9728):
  `{ resource: <origin>/outboard/mcp, authorization_servers: [<origin>/outboard],
  bearer_methods_supported: ["header"], resource_name }`.
- `GET /outboard/.well-known/oauth-authorization-server` (also
  `/.well-known/oauth-authorization-server/outboard`, RFC 8414): issuer
  `<origin>/outboard`, the three endpoints below, `code` only,
  `authorization_code` and `refresh_token`, S256 only, auth method `none`.
  The root paths are routed by the Astro integration, the node adapter and
  the Worker; a Next app adds `app/.well-known/[...path]/route.ts`.
- `POST /outboard/oauth/register` (RFC 7591, JSON): `redirect_uris` (1–10,
  https, or http on localhost/127.0.0.1/[::1]; no fragment) and
  `client_name` (80 characters). `201` with `client_id` — a signed
  `{typ: "client", uris, name, iat}` — and `token_endpoint_auth_method:
  "none"`, whatever was asked: a public client, PKCE in place of a secret.
- `GET /outboard/oauth/authorize`: an unknown client or unregistered
  `redirect_uri` is a 400 page, never a redirect (a loopback address
  matches on any port). Then `response_type=code` and an S256
  `code_challenge`, else back to the app with the error. Signed out: 303
  to sign-in with `next` back here. Signed in: the consent page (the
  sign-in page's frame) naming the app, its redirect host, the person and
  what their role lets it do, with a form whose signed `{typ: "consent",
  email, client (the client id's hash), uri, challenge, state, exp: 10
  minutes}` posts back.
- `POST /outboard/oauth/authorize` (form; same-origin only): the consent's
  person must be the one signed in. `allow=1` redirects with `code` —
  `{typ: "code", email, client, uri, challenge, exp: 2 minutes}` — and
  `state`; anything else with `error=access_denied`.
- `POST /outboard/oauth/token` (form or JSON; CORS open):
  `authorization_code` checks the client, the code's client and
  `redirect_uri`, and the PKCE verifier; `refresh_token` checks the
  client and that the person is still in `users.json` and not revoked
  since the token's `iat`. Both answer `{ access_token (a person token,
  1 hour), token_type: "Bearer", expires_in: 3600, refresh_token
  ({typ: "refresh", email, client, iat, exp: 90 days}) }`. Errors are
  RFC 6749's `{ error, error_description }`.

A code isn't single-use (nothing is stored): its two minutes, its client,
its address and PKCE bound it. Sign out everywhere (`tokensFrom`) ends
every app's tokens.

### Slack

The site's own Slack app asks its agents. Mention the app in a channel and
it does what a mention of the agent in a release's chat does: the same
agent (its role, skills and model) works the request as the Outboard
person who asked, commits on a release, and answers in the Slack thread.
The conversation stays in Slack: Outboard writes no thread for it. Only the
release, its commits and its proposed change land in the repository, so
the release shows in Outboard like any other.

- On when `SLACK_BOT_TOKEN` and `SLACK_SIGNING_SECRET` are set (option
  `slack`; `null` turns it off). The app's bot scopes: `app_mentions:read`,
  `chat:write`, `chat:write.customize`, `users:read`, `users:read.email`,
  `channels:history`, `groups:history`, `reactions:write`; its one event,
  `app_mention`.
- `POST /outboard/slack/events`: 404 when Slack isn't set up; 401 unless
  `X-Slack-Signature` is Slack's v0 HMAC-SHA256 of `v0:<timestamp>:<body>`
  with the signing secret and `X-Slack-Request-Timestamp` is within five
  minutes; Slack's `url_verification` answered with its `challenge`; a
  retry (`X-Slack-Retry-Num`) answered 200 and ignored. An `app_mention` by a
  person is answered 200 at once and worked after: in this process, or
  handed to `agentDispatch` as `{ slack: { channel, ts, thread, user, text } }`
  (`AgentJob.thread` is then absent; a Worker's `OutboardAgent` runs it as it
  runs a thread, through `outboard.slack(ask, origin)`).
- **Who asks.** `users.info` gives the Slack account's email; the person
  in `users.json` with that email asks, with their role. A bot, a
  deactivated account or a guest (`is_restricted`, `is_ultra_restricted`)
  is nobody: the app answers that it takes requests only from the site's
  team in Outboard. A role whose `agent` is `none` is told so; `content`
  keeps the run to content, as on the page.
- **Which agent.** The first agent the words mention (`@designer`), else
  the one already answering in the Slack thread, else the site's default.
  An agent that works from a session (`runtime: "session"`), or a site with
  no writer, can't take a Slack request, and the app says so.
- **The conversation.** The thread's messages (`conversations.replies`, up
  to 50, the newest 30 read) are the request's context, each by the
  Outboard handle of the person behind it where there is one. Mentions read
  as `@handle`, links as Markdown.
- **The release.** Every reply the app posts carries Slack message metadata
  `{ event_type: "outboard_release", event_payload: { release, agent } }`
  (`release` empty while there is none). A later mention in the thread reads
  it back and works on that release while it is unpublished; Outboard keeps
  no record of which Slack thread is which release. The run is told the
  site's open releases, and its `use_release { release }` tool (a
  conversation's only) moves it to one the person names ("add this to
  Spring launch"), from any thread, before its first commit; the replies
  then carry that release. With none, the run reads
  the live branch, and its first commit starts a release named after the
  request (its first words), created by the person who asked, with its
  proposed change and the `draft-created` tasks, as New release does. A
  role that can't start releases (`edit` false) gets the refusal as the
  tool's error, and the agent says so. A question that changes nothing
  starts no release.
- **The answer.** Each `reply` the agent makes is posted in the thread as
  the agent's name (`chat:write.customize`), its Markdown as mrkdwn, a
  question's options as bullets, and, once there is a release, a line:
  `Draft: <name> · Preview · Open in Outboard`. Preview links the release's
  preview build when it has the newest commit, else reads "Preview
  building…", and the reply is updated with the link once the build is
  ready (the agent's own wait, `previewWaitMs`). Open in Outboard is the
  live site's `/outboard/handoff?scope=<slug>&path=/`, which signs the person
  in and lands them on the release. The preview stays team-only.
  An `eyes` reaction sits on the mention while the agent works.
- Commits are the agent's, subject suffixed `(Slack)` where a thread's are
  `(#n)`. Attachments in Slack aren't read; the agent says so if asked to
  use one. Publishing stays in Outboard: the agent has no publish tool.

## 6. Search, new pages, content

### Search and the navigator

Outboard reads the site's pages **the way a visitor reaches them**: the
sitemap (`/sitemap-index.xml`, else `/sitemap.xml`, one level of index),
the links from `/`, and the pages threads are on (so a new page is found
before anything links to it), same origin only, never under the base path,
at most 300 pages, four at a time, through the server that answers (the
node adapter's own address when it serves the site). Each page gives its
`<title>`, its readable text (its `<main>`, else its `<body>` without
`header`/`nav`/`footer`; scripts, styles and SVG dropped; 20,000
characters) and the corpus entries it shows (its `data-outboard-field`
annotations). A crawl is fresh for 60s; a stale one is answered while the
next runs; a content save or a new page marks it stale. No routes manifest
is needed — when the corpus has one, it decides which page shows an entry.

The corpus is the `corpus` option (absolute or relative to the repo), else
`OUTBOARD_CORPUS_ROOT`, else `<repo>/outboard` when it holds a
`corpus.config.json`; none means pages only.

| Method · path | Body / query | Returns |
|---|---|---|
| `GET /outboard/api/index` | — | `{ pages: IndexItem[], corpus: null \| { collections: { name, label, count }[], items: IndexItem[] } }` |
| `GET /outboard/api/search` | `?q=` (2+ characters) | `{ q, hits: SearchHit[] }` — at most 40, most occurrences first |
| `GET /outboard/api/entries` | `?id=` | `EntryView` (404 without a corpus or an unknown id) |
| `PUT /outboard/api/entries` | `?id=`, `{ version, doc: EntryDoc }` | The new `EntryView`; one commit as the person on the active draft — for a claim, with every run citing it whose words hold its old statement, value or figure carried to the new one; 409 when the file changed since `version`; 422 when the page doesn't fit the content model or a field isn't plain text |
| `PATCH /outboard/api/fields` | `{ entry, path, value }` | `{ ok, version }` — Edit mode: one field, by its annotation path, to a plain string; one commit |
| `GET /outboard/api/fields?entry=&path=…` | — | `{ values: { [path]: string \| null } }` — up to eight fields as written, null where one holds anything but a string: a button's `target` and `intent` for its bar in Edit mode |
| `PATCH /outboard/api/fields` | `{ entry, fields: { path, value }[] }` | `{ ok, version }` — up to eight plain fields of one entry as one commit: a button's label, link and style saved together |
| `PATCH /outboard/api/fields` | `{ entry, path, shown: Run[], runs: Run[] }` (`Run = { text, marks?: ("strong" \| "em")[], href? }`) | `{ ok, version }` — Edit mode with formatting: a page field of runs, set from what the page shows. `shown` is the field as the page drew it before the edit and must read back as the stored runs (else 409: edit it in the content editor); a link keeps its stored target when its address is one the page drew for it. 422 for a field that cites a claim, or formatting on a plain-string field |
| `GET /outboard/api/moves?entry=` | — | `{ lists: { [parent]: id[] }, groups: id[] }` — what Edit mode can reorder on a page: every list of blocks by its parent's id (`""` for the page's own), a bound group's items left out (its query orders them), and which parents are groups |
| `PATCH /outboard/api/moves` | `{ entry, id, after: id \| null }` | `{ ok, order, version }` — Edit mode moves a block among its siblings, to just after `after` (null: first); one commit as the person, ids kept, each block's text as written. 409 when `id` is in no list or `after` isn't its sibling |
| `PUT /outboard/api/assets` | `?id=`, `{ version, type, data (base64), width?, height? }` | The asset's new `EntryView` — its picture replaced: the file written beside the old one under a new, content-hashed name, the record pointed at it, the old file removed, one commit; its id, alt text and every use stay. 409 on a stale `version` (the assets file's); 415 for a file that isn't the PNG, JPEG, WebP, GIF, AVIF or SVG it says |
| `POST /outboard/api/assets` | `{ type, data (base64), width?, height?, alt?, hint? }` | `201 { id }` — a new asset: its id from `hint` (`asset.<hint>`, numbered when taken), the file under `uploads/` with a content-hashed name, the record added to `assets/assets.json` (created when missing), one commit. 415 for a file that isn't the picture it says |
| `GET /outboard/new` | `?path=` | The new-page canvas (HTML); 303 to sign-in without a session, 303 to the path once it is a page, 400 for a path that can't be one |

`IndexItem = { kind: "page" | "entry" | "global" | "claim" | "asset", id,
title, detail?, path? }` — `id` is a path for a page, else an entry or
global id (`pages/pricing`, `globals/footer`), a claim id or an asset id;
`path` is the one page that shows it, when one does. Page titles drop the
suffix most of them share (" · Meridian"); a page that carries `<meta
name="outboard:label" content="Home">` in its head is listed by that
name instead, here and wherever Outboard names the page (a comment's
page, who's here), and its `<title>` stays what visitors see. `SearchHit = IndexItem & {
snippet, match: [start, end], count }`; words match where a word starts
("team" finds "teams", never "steam"), accents and case ignored.

**Page settings.** Every page has settings, with or without content:
the pencil on its row in Pages opens them as an entry with the id
`page:<path>` (`GET`/`PUT /outboard/api/entries?id=page:/work`, a `json`
doc of fields). Four are standard, read from the page's head: `label`
(its name in Outboard, `outboard:label`), `title`, `description` and
`image` (`og:image`, a field of kind `image`: the picture shown, replaced
by upload). The rest are whatever its settings file declares:
`<root>/pages/<path>.json` (`pages/index.json` for `/`), `{ "fields": {
"showNews": { "type": "boolean", "label": "Show latest news" } },
"values": { "showNews": true } }`, fields typed as a collection's are
(string with `options`, number, boolean, date, list). The page's own code
reads `values`; an agent asked for a setting writes the file and the code
that reads it. These files are the site's, like its content: a release
shows them, an agent may write them, and a change to one builds a preview.

A save goes where the value lives, as one commit by the person: the
settings file when its `values` hold the key; else the page's HTML file,
its head rewritten (Open Graph and Twitter tags that repeated the old
value follow); else the page's route file (`.astro`, `.jsx`, `.tsx`),
where exactly one quoted string or element says the old value. A name in
Outboard that none of those hold is kept in the settings file, and the
index reads it from there. Anything else comes back on the saved entry as
`ask`, words for an agent, which the overlay posts to the release's chat;
until the site's build shows a value saved outside an HTML file, the
editor shows what was saved. `POST /outboard/api/page-image` `{ page,
type, data (base64) }` adds a share picture to the site's own files
(`images/` under its pages' folder, else `public/images/`) and returns
`201 { url }`. An entry that a page shows (a site's own Markdown with a
`route`) opens with that page's settings first, their paths prefixed
`@page/` and grouped under "Page settings"; a standard setting its own
fields already say (title, description, a share picture) isn't shown
twice, and one save commits both files.

**The Content panel** reads the index into sections it opens on:
Pages, each collection (its entries no page row already opens), Globals,
Claims and Assets, in that order, empty ones left out; a site with one
section opens on it. A section is gone into and the panel's head reads
Back and its name; Escape goes back up a level, and closes at the top.
Inside one, folders follow each thing's address, nothing stored: a page
by its path's parts (`/blog` and `/blog/…` make Blog, named by the page
at `/blog` when there is one), an asset by its id's middle parts
(`asset.team.*` make Team), one level per part. A folder stands for two
or more things and sorts among the rest A to Z by name, the page a folder
is named for first (the home page tops Pages). Where you are is kept for the tab. The find bar
searches every section from any level, the head reading Content while it
does, and a result in a folder names it.

**Arranging it**. Claims, globals and a collection's entries have
no address to fold by, so people make folders for them; and any level,
pages and assets too, can be dragged into an order of its own. Both live
in `outboard/structure.json`, beside `outboard.json`, and ride in
`GET /api/index` as `structure`:

```json
{
  "$schema": "outboard/structure/v0.1",
  "sections": {
    "claims": {
      "folders": [{ "id": "pricing-x1y2", "name": "Pricing", "items": ["claim.price-team"] },
                  { "id": "security-3k9p", "name": "Security", "in": "pricing-x1y2", "items": [] }],
      "orders": { "": ["claim.soc2", "folder:pricing-x1y2"] }
    },
    "pages": { "orders": { "blog": ["/blog/two", "/blog"] } }
  }
}
```

A section is keyed by its id (`pages`, `c-<collection>`, `globals`,
`claims`, `assets`); a level by `""` (the section's top) or a folder's id
(an address folder's too: `blog`, `docs/guides`); a row by a thing's id or
`folder:<id>`. A level's order lists rows first; what it doesn't list
follows, A to Z. A thing sits in its first folder that lists it, a thing
in no folder (or one that's gone) at the top; ids that no longer exist are
passed over. The file is read leniently: what it can't use is left out.
It is saved like Settings, on the branch Outboard reads settings from, one
commit as the person per change, so every release shows the same
arrangement; it organizes the panel, never the content, and never
publishes.

| Method · path | Body | Returns |
|---|---|---|
| `PUT /outboard/api/structure` | `{ ops: StructureOp[] }` (1–50) | `{ structure }` — applied to the file as it stands, one commit (`Content: move one thing in claims to “Pricing”`); 403 for a role without `edit`, 400 for an operation it can't read |

`StructureOp` is `{ op: "folder", section, id, name, in? }` (the overlay
names it, so it shows before the save), `{ op: "rename", section, id,
name }`, `{ op: "delete", section, id }` (what it held, folders too, moves
up a level), `{ op: "move", section, keys, to: id | null }` (things and
`folder:<id>`s; a folder never goes inside itself) or `{ op: "order",
section, level, keys | null }` (null sorts it A to Z again). The overlay
applies each at once and sends them in order; a failed save puts back
what the repository holds. While arranging, rows can be picked (a circle
on each row, or Shift-, Cmd- or Ctrl-click) and moved together: one
`move` with every key from Move to, or dragged as a block, in the order
they stand, by dragging any one of them.

**An entry's fields, typed**. A Markdown or JSON entry's
`doc.fields` are `EntryField`s, and each edits as what it is:

```ts
interface EntryField {
  path: string; label: string;
  value: string;            // a number as written, "true"/"false", a date YYYY-MM-DD; a list's items joined, to read
  editable: boolean; long?: boolean;
  kind?: "text" | "number" | "boolean" | "date" | "choice" | "list" | "entry" | "asset" | "claim";
  items?: string[];         // a list's items: what a save of a list sends
  of?: "text" | "choice" | "number" | "date" | "entry" | "asset" | "claim";
  options?: string[];       // a choice's values, or a list's
  collection?: string;      // the collection an entry reference picks from
  refs?: "id" | "slug";     // how a reference names its entry: `posts/hello` (a corpus), `hello` (a site's own Markdown)
  required?: boolean; description?: string;
  missing?: true;           // declared, but the entry lacks it: written once it has a value
  suggest?: string[];       // a free list: what the collection's other entries hold, most used first
}
```

The kind comes from the collection's declared fields (`collection.json`
in a corpus, `collections.<name>.fields` in outboard.json), declared
fields first and in their order; a field nobody declared is guessed from
its value (a number, true or false, `YYYY-MM-DD`, a list of strings), and
a declared field whose value doesn't fit its type shows as the value is.
`PUT /api/entries` stores each as its kind (a number, a boolean, a list),
leaves a `missing` field nobody filled out of the file, and answers 422
for a value outside `options`, a date that isn't one, a number that
isn't, or a `required` field left empty. YAML keeps its style: a quoted
string stays quoted, `tags: [a, b]` stays on one line.

**A site's own Markdown**. outboard.json's `collections` names
folders of Markdown the site keeps where its framework reads them; no
corpus is needed:

```json
"collections": {
  "blog": {
    "path": "src/content/blog",
    "label": "Blog",
    "route": "/blog/:slug",
    "fields": {
      "title": { "type": "string", "required": true },
      "pubDate": { "type": "date", "label": "Published" },
      "draft": "boolean",
      "tags": { "type": "list" },
      "status": { "type": "string", "options": ["idea", "ready"] },
      "author": { "type": "entry", "collection": "authors" },
      "related": { "type": "list", "of": "entry", "collection": "blog" }
    }
  },
  "authors": "src/content/authors"
}
```

A name is lowercase letters, digits and dashes (not `pages` or
`globals`); `path` a folder in the repository; `label`, `route` (with
`:slug`, the page an entry is at) and `fields` optional; a string is
shorthand for `{ "path" }`, and a field's string for `{ "type" }`. Field
types are Outboard Data's (`string`, `number`, `boolean`, `date`, `list`
with `of`, `entry` with `collection`; `options` on a string or a list of
strings); `asset` and `claim` are a corpus's, so they read as text here.
Every `.md`, `.mdx` and `.markdown` file under the folder is an entry
`<name>/<path under the folder, extension off>`. They ride in
`GET /api/index` as `corpus.collections` and `corpus.items` (so `corpus`
is non-null on such a site; `session.corpus` stays what it was, whether
there is a corpus), in `GET /api/search`, and open and save through
`GET`/`PUT /api/entries` as `{ kind: "markdown", fields, body }`: one
commit as the person on the active draft, to the file itself. A part
nobody changed stays byte for byte (the frontmatter's comments and
quoting, the body); a file whose frontmatter isn't YAML lists and opens
read-only; a reference is stored as the entry's slug. A corpus's
collection of the same name wins. `find_content`, `read_content` and
`edit_content` (§5) reach them through the same routes. A bad entry in
`collections` is warned about once and left out.

**Set by the site**. A site's developers choose the sections in
`outboard.json`'s `ui.content` (`ui` is one key for Outboard's interface:
`content` here, `tabs` beside it from the customization plan, one reader
in `server/ui.ts`, and it reaches the overlay on the session as `ui`):

```json
"ui": { "content": { "sections": [
  { "show": "pages" },
  { "show": "pages", "label": "Docs", "match": "/docs/**" },
  { "show": "collection:blog", "label": "Posts", "folders": "none" },
  { "show": "claims", "folders": "hand" }
] } }
```

`show` is `pages`, `collection:<name>`, `globals`, `claims` or `assets`;
`label` replaces the kind's own; `match` takes things by address (a page,
or an entry with a path) or id (anything else), `*` within one part, `**`
across parts, a trailing `/**` taking the folder's own page too;
`folders` is `address` (folded by address or id), `hand` (folders people
make) or `none` (one list), defaulting to the kind's own (address for
pages and assets, hand for the rest). A thing goes to the first section
whose `match` takes it, else the first of its kind with no `match`; what
none takes sits in an automatic "Other" (id `other`, hand-made folders),
so nothing becomes unreachable and search finds everything. A section's
id keys its arrangement in structure.json: the kind's own id for the
kind's first section with no `match` (else its first), so arranging done
before the config stays; `id` as given; else one from the kind and label
(`pages-docs`). A matched section of pages folds below its fixed part, so
Docs opens on Docs' pages and not one folder. A bad value is warned once
and left out; with no `ui.content`, Content shows today's sections.

**Gated pages**. Outboard finds the site's pages by reading it
signed out (the sitemap, then the home page's links), so a page behind
Outboard's sign-in is never found. The site lists them in
`ui.content.gated`, each a path on the site and a title:

```json
"ui": { "content": { "gated": [{ "path": "/analytics", "title": "Analytics" }] } }
```

They join the index's pages marked `gated: true` (in place of whatever the
crawl read at that path, which is the sign-in page) and show in their own
section, Gated, after Pages: `show: "gated"` is a kind like the others,
placed, renamed or matched in a list of sections, and folded by address.
Content's find bar finds them by title; nothing else about them is read, since their
content is the site's own code, not the corpus. A path must start with
`/`; a title left out comes from the path's last part.

The index, search and the content routes read the corpus as the active
release's branch holds it: the working tree when the store's working tree
holds that branch (local), else the branch's files through the store (a
hosted site — never the deployment's copy, which is the published corpus
as of the last deploy). A write starts from that same file and commits on
that branch.

`EntryView = { id, itemKind, title, file, path?, version, doc, readOnly? }`;
`version` is a hash of the file's text. `EntryDoc` is, by kind:

- **page** `{ title, description, body, unsupported }` — the page as a
  document: Outboard Data's `pageToDocument`, saved back through
  `documentToPage` (derive, reconcile the stored block ids
  carry what Markdown can't hold, check the schema). `unsupported` lists
  blocks the document can't show; they are kept as they are.
- **markdown** `{ fields, body }` and **json** `{ fields }` (globals too) —
  `fields: { path, label, value, editable, long? }[]`, every text leaf; a
  string is editable unless its key names machinery (`id`, `type`,
  `target`, `href`, `src`, `claimRef`…); inline runs are editable only when
  plain (no marks, claim or link); a save sends the fields back and only
  the changed ones are written.
- **claim** `{ statement, value }`, **asset** `{ alt, url }`.

The overlay edits a page's or a Markdown entry's `body` in the block
editor: formatted blocks, Markdown only as a typing shortcut. The
body stays Markdown here and on disk; every part nobody edited goes back
byte for byte, and what the editor can't show (a table, an image, an
embed, HTML) is kept as written.

Roles: `commenter` reads content (`readOnly`), and a write answers 403;
every other role edits. A corpus outside the repository is read-only.
`session` gains `corpus: boolean`.

### New pages

`POST /outboard/api/threads` takes `request: { kind: "page" }` with `anchor:
null` and `page.path` the new page's path (lowercase segments,
`/careers`, `/blog/spring-menu`; never under the base path). The thread
records `request` and is queued for the first agent whether or not it
names one; `queue` and `get_request` carry `request: "page"`, and the
guidance says to write corpus entries and claims first, then the page in
the site's own code, committing section by section.

`GET /outboard/new?path=` is the blank canvas: the site's home page with its
`<main>` emptied (or its header and footer around an empty `<main>`),
`<main data-outboard-new-page="<path>">`, `<meta name="outboard-new-page">`, a
`<base href="/">` so relative links resolve, a minimum height, and the
loader. The overlay centres a composer in it; once the request exists the
card follows the agent's state, and as soon as the path answers 200 with
HTML the canvas becomes the page.

### The release's chat

The panel the pill's Chat opens is the release's chat: a message is a
thread posted with `anchor: null` and no `request` to `POST
/outboard/api/threads` on the active scope, `page` the page it was posted
from. A mention queues an agent as a comment's does. `get_request`'s
`guidance` (and the built-in agent's request) tells the agent it is a
message pinned to nothing: do what it asks on the release's branch; a new
page it asks for gets a path the agent chooses and is built as a new-page
request is, the path said in the reply; a question is answered with no
change.

### Edit mode

The pill's mode menu offers Edit on a corpus site to roles that edit. While
editing, every `[data-outboard-field]` is outlined; a click makes it editable
in place (`contenteditable="plaintext-only"`), Return or clicking away
saves through `PATCH /outboard/api/fields`, Escape restores the words.
Shift+Return is a soft return: a line break saved as a newline in
the field's string (a run's text already holds one the same way), drawn by
the site as `<br>`; on a site without a corpus, `PATCH /outboard/api/text`
writes it into the page's file as `<br>`. A button's label, a page's
`meta.*` and a code block (whose own newline is literal) take none. A
page's prose — a text block's or a quote's content, a list entry — edits
with its formatting: selecting words there shows the content
editor's own selection bar (bold, italic, link; ⌘B, ⌘I, ⌘K), and the save
sends the runs. A field that cites a claim, an image, or formatting a
field can't keep opens in the content editor instead.
A label drawn as a link (a field ending `label` inside an `<a>`: a page's
action block, a global's link) opens with the content editor's button bar
under it: Label, Link and, on a page, Style, with Cancel and Save.
The Link field's page icon opens a search of the site's pages (the index
every panel shares); a pick writes a corpus page's id (`page.signup`), any
other page's path, and a URL can still be typed. Its link and style are read
with `GET /outboard/api/fields` and saved with the label in one commit.
The bar under a field carries the formatting bar's own buttons: Suggest, named, where the session offers `rewrites`, then after a
line Comment as an icon alone, the lesser way out; Cancel
and Save join them once something has changed (a button's bar always has
them). Suggest opens the comment box on the field as an ask, not a
comment: the person says how the words should read, and the answer from
`POST /outboard/api/rewrites` is a block of options under the box; nothing is
posted or saved. While the box is open it is the one thing floating:
the bar steps aside, and the box's bottom edge carries arrows and
a count ("Original", "2 of 3") that step through the options where they
stand, which is how a phone reads them, with Cancel (the words go back
and the box closes, the field still being edited, its bar under it again) and the edit's own Save. An option shows in place while it is pointed at, and stays once
chosen. Sending the ask again, changed or not, replaces the options with
others (`shown` carries the last set). Closing the box leaves the words as
they stand, under the bar again. Typing in the field ends the options;
Save commits what the field holds. In a field that keeps formatting, the
selection bar has Suggest too: it asks about the selected words alone
(`within` carries their passage) and an option takes their place. Comment
puts the words back and pins a comment on the element instead, in Comment
mode.

The options are one block wherever choices are offered (`Options`): a
group with a 1px outline and rounded corners, a line between its rows,
the chosen one filled with a check at its right edge. An agent's
`question` may end in the same block: `options` on its comment,
two to four short answers under its words in the thread; the one a person
picks is posted as their reply. Once anyone has replied the block is
spent: it stays, no longer pressable, the answer checked when the reply
was one of its options.

A block can be moved where it stands. Edit mode reads
`GET /outboard/api/moves` for the page's entry and offers a move on each list
whose blocks the page draws (`data-block="<id>"`) in the content's order:
a group's items always, any other list only inside an element marked
`data-outboard-order="<parent id>"` (the entry's id for a page's own blocks),
since a page may place its sections by hand. The block under the pointer
shows a Move tab: drag it, or press it and step it with the arrows on its
bar or the keyboard (⌥ with an arrow from a field), or hold ⌥ and drag
the block from anywhere on it (an open hand over the smallest block
under the pointer that can move, which is ringed); the page moves the
site's own elements at once and `PATCH /outboard/api/moves` saves. Order kept
in a template's code (a card's parts) is a request for @Claude.

A page opened in the content editor starts with its settings: its
path (`meta.canonicalUrl`), a search title (`meta.seoTitle`, absent when
it is the title), its description, and a share image (`meta.image`, an
asset; absent, the site's). `EntryDoc` for a page carries `path`,
`seoTitle` and `image`. A changed path saves at once and, with an agent,
posts a request to serve the page there with the old path redirecting. A
button line (`→ [Label](target) {style}`) is a block of its own in the
editor: a chip that opens a bar for its label, link and style.
Presence states gain `editing`.

## 7. Roles, releases, QA, the built-in agent

### Roles

```json
"roles": {
  "admin":     { "label": "Admin",     "edit": true,  "agent": "anything", "publish": true,  "manage": true },
  "marketing": { "label": "Marketing", "edit": true,  "agent": "anything", "publish": true },
  "editor":    { "label": "Editor",    "edit": true,  "agent": "anything", "publish": true  },
  "commenter": { "label": "Commenter", "edit": false, "agent": "content",  "publish": false }
}
```

- `edit`: Edit mode, the content editor, starting releases.
- `agent`: what a mention of an agent asks for — `none` (the mention stays a
  mention; no queue, no page requests, no QA), `content` (the request may
  change corpus entries, claims and assets only — `thread.agent.allow:
  "content"`, carried to MCP's `queue` and `get_request` and enforced by the
  built-in agent), `anything` (content and code).
- `publish`: Publish a release (Admin and Editor by default; a Commenter
  can't). Everything still lands on a draft first;
  Publish is the review.
- `manage`: settings, agent tokens, deleting anyone's comments.

Unset fields default from the built-in role of the same name, else a
commenter's; a user whose role isn't listed is a commenter. The session's
`user.can` is the user's role.

### Releases: the view, the check, Publish

`releases/<slug>.json` gains `base` (the branch it was started from and
publishes into) and `published: { by, at } | null`. A hosted store opens a
draft pull request for the release after its first commit, once the
answer to its creation has gone; the release view's `release.pr`
is its URL. The view builds the index that names content changes only
when the release changed the corpus.

| Method · path | Returns |
|---|---|
| `GET /outboard/api/releases/:slug/changes` | `{ release, base, content: ContentChange[], code: CodeChange[], commits, conversation: { total, open }, check: CorpusCheck \| null, live: { files } }` — `conversation`: the threads in the release's chat tabs, `open` those not resolved — no review items, and for General updates none already live; `live.files`: files the live site changed since the release left it, Outboard's own aside. Sent with a weak `ETag` naming the release's head, its base's head, its threads' version and its record; `If-None-Match` with it answers 304 with nothing recomputed. A hosted release whose proposed change isn't open yet is sent `no-store` |
| `POST /outboard/api/releases/:slug/update` | Bring In Live Changes: `{ release, files }` — the release's base merged into its branch (never a rebase); 403 without `edit`; 409 naming the files both changed (nothing moves) |
| `POST /outboard/api/releases/:slug/discard` | Discard changes: `{ files? }` — the named files, or every one without `files`, put back as the live site had them where the release left it (a new file removed), in one commit on the release's branch as the person; Outboard's own files never move. `{ release, files }`; 403 without `edit`; 409 when a named file isn't in the release or nothing is left. `{ files: [file], part }` discards one change inside a JSON entry: `part` as the report's item names it, only that value put back, the entry's other changes kept; 409 when the release no longer has that part |
| `POST /outboard/api/releases/:slug/move` | Move changes: `{ files, to }` — the files as the release has them committed on release `to` (`main`: general updates, where they draft on a hosted store), then put back in this one as `discard` does; two commits as the person. `{ release, to, files }`; 403 without `edit`; 400 for the same release; 409 when `to` changed one of the files too (nothing moves), when general updates go live as made, or when `to` is published |
| `GET /outboard/api/releases/:slug/changes?thread=n` | The same, only for commits whose subject names `#n` (a thread's own changes), without `conversation` and `check` |
| `POST /outboard/api/releases/:slug/summary` | `{ summary }` — the release in two or three sentences, written now by the writer's quick model (the default agent's `quickModel` when it names one) from the list of changes: names, changed words and commit subjects, never a file's path or contents. Nothing is saved; the overlay keeps it in the browser until the release's changes move. Offered where the session carries `summaries` (a role that edits or publishes, the writer set up). 403 for another role; 503 without the writer; 409 when nothing has changed; 429 past six a minute; 502 when the writer declines or fails |
| `POST /outboard/api/releases/:slug/publish` | `{ release, active, note?, commit }` — `commit`: the live branch's head after it, what the live site builds next; 403 without `publish`; 409 with `{ error, check }` while the corpus check finds errors; 409 on a merge conflict, naming the files both changed (nothing published). With `Accept: application/x-ndjson` it answers as it goes: a line `{ "step" }` as each step begins — `check`, `save` (the release marked published; for General updates, the publish recorded), `merge`, `switch` (a checkout back on the live branch) — then `{ "done": <the answer> }`, or `{ "status", "error", "check"? }` for a refusal; no cookie is set, since a published release in it reads as general feedback |
| `GET /outboard/api/published?commit=` | Where a publish is on its way to the live site: `{ state: "live" }` once the live site (outboard.json's address, else this deployment) serves the commit or one after it, or a commit that differs from it only in Outboard's own files, which build nothing; `built` when the host's build finished and the live site doesn't serve it yet; `building`, with `startedAt` and `typicalMs` (how long the live branch's last finished build took); `waiting` before the host reports a build; `failed`. A store whose host reports no builds and a live site that says nothing of its commit: `live`. The overlay takes a `waiting` of more than a few seconds, on a host that reports no build (a token that can't read its checks), as the build under way from the merge, measured against how long this browser's last publish took |
| `POST /outboard/api/releases/:slug/undo` | Undo a published release: `{ before? }` starts a release, `Undo “<name>”` — or with `before: true`, `Roll back to before “<name>”` — from the base it published into, its draft one commit as the person that takes the publish back (three-way, so changes published since stay) or puts every file as it was just before it published. Outboard's own files never move. The new `Release` (201), active as a new release is, its proposed change opened after. 403 without `edit`; 409 when it never published, when its publish can't be found, when a later change edited the same lines (undo alone: roll back instead), or when nothing would change — and then no release is left behind |
| `DELETE /outboard/api/releases/:slug` | Delete Release: `{ release, active }` — the release marked `deleted` on its branch, its proposed change closed; general updates when it was the person's release. 403 unless whoever started it (with `edit`) or `publish`; 409 for `main` or a published release; 404 once deleted |

- Changes are three-dot: files the release changed since it left its base.
  Outboard's own files are the conversation, not changes.
- `ContentChange = { file, entry, title, kind, status, path?, items:
  DiffItem[], threads, by }` — a corpus file walked field by field: blocks
  matched by `id`, text runs read as text, a page's `meta` as "Page title".
  `DiffItem = { label, change: added | removed | changed, before?, after? }`,
  e.g. `{ label: "Hero section · Subtitle", change: "changed", before, after }`.
- `CodeChange = { file, label, note?, group, collection?, bytes?, url?,
  status, added, removed, path?, subjects, threads, by }` — `label` names
  the change for a person: a page by its address's last word ("Careers",
  "Home"), a file that draws many pages by their folder ("Blog pages"), an
  entry of the site's own content by its title, anything else by its
  file's name, never its path. `note` says what kind of thing it is where
  the name doesn't ("Component", "Styles", "Setup"). `group` is where the
  release view lists it: `page`, `content` (a file under a `content/`
  folder, with its `collection`), `media` (a picture or other file the site
  serves, with its `bytes` and, under `public/` or the pages folder, the
  `url` it is served at), `style` (stylesheets, fonts), `component` (components and layouts) or
  `code`. `path` is the page to preview.
- The release view lists changes by kind: Pages (page entries and `page`),
  Content (other entries and `content`), Media, Styles, Components, and Behind the
  scenes (`code`), which starts closed. Four or more entries of one
  collection, or four or more media files, are one row that opens.
- `CorpusCheck = { errors, warnings, problems }`: the validator over the
  release's corpus (the working tree when its branch is checked out, else
  the branch's corpus files in a scratch directory).
- Publish: mark the release published on its branch, then merge it into
  its base (its pull request, when there is one). A conflict undoes the
  mark. Afterwards general feedback is active; a published release can't
  be activated again.
- Undo: the store finds the merge that published the release
  (`findPublish`: on its base's first-parent line, the merge whose second
  parent is the release's tip) and `apply`s the change from that merge to
  its first parent onto the new draft — git `merge-tree --merge-base`;
  on GitHub, which has no revert, a commit on the merge holding its first
  parent's tree, merged in. A roll back applies the change from the live
  site to that first parent instead. Optional on a store: the memory store
  has neither, and answers 409.
- Commit subjects: `Mark “Q1 launch” published`, `Publish “Q1 launch”`,
  `Undo “Q1 launch”`, `Roll back to before “Q1 launch”`.
  An agent's change names its thread (`Hero subtitle shorter (#3)`).

### QA

`POST /outboard/api/qa` with `{ path }` (one page) or `{ release: true }`
(every page the active release changed, and the pages its threads are on;
at most 25) → `{ checked: [{ path, title, findings, filed }], filed,
skipped }`. Needs a role whose `agent` isn't `none`.

Checks over the page's HTML as a visitor gets it: links and images that
don't load (another site's link counts only on 404 or 410), empty links, a
missing or long title or description, `<html lang>`, one `h1`, images
without `alt`, words typed twice, and — with the writer set up — spelling
and grammar quoted exactly from the page. Each finding is a thread from the
first agent (first comment `kind: "agent"`, tags `qa` plus `bug`, `seo`,
`a11y` or `copy`, `agent: null`), with `qa: { check, key }`; a finding whose
key a thread in the scope already has is never filed again. A finding in
the site's chrome (outside `<main>`) is keyed for the site, so it is filed
once, not once per page. One commit per page: `QA: 3 findings on /pricing`.

QA asked for in words runs the same check. A request that asks
for QA and nothing more — `QA this page`, `QA all the pages in this
release`, `proofread /pricing`, `check this page for broken links`; what
`qaAsk` in `threads.ts` reads — is run by code, with no model, whichever
agent it is for and whoever runs that agent's other work: the agent picks
the thread up (`started`), the check runs in the thread's scope on the
thread's page, the named path, or every page of the scope's release, the
findings are filed as that agent, and its `done` reply says what it found,
page by page, and resolves the thread (left open when there was nothing
to check). A chat message (pinned to nothing) that asks only for QA and
names no agent is for the site's default agent, as a page request is. A
request for QA and more ("QA the pricing page and fix the typos") goes to
the agent's model, which runs the check with `run_qa`.

### The built-in agent

`agents[].runtime`: `builtin` — Outboard works the agent's queue itself — or
`session` — a connected session over MCP. Default: `builtin` when the
writer is set up, else `session`. `agents[].model` is the site
owner's pick of model; default the writer's (`claude-sonnet-5-5` unless
`OUTBOARD_WRITER` names another). The loop calls the writer's `turn`
(`@nocodesupplyco/outboard-models/writer`) at medium effort; another provider is an
adapter there. A builtin agent's MCP `queue` answers `[]` with a note.

`agents[].default` marks the site's default agent: the one
Outboard's own jobs go to (Suggest's quick model and voice, QA, auto-tags, a
new page's request) and the first `GET /outboard/api/session` lists. One
agent at most; none marked, the first is it. Settings asks only once there
are two, and a save keeps one mark (none for a lone agent).

`agents[].quickModel` is the model an agent's quick turn runs
on: a writer's model id, or `off` for none; unset, the writer's quick
model (`quickModel()` in `@nocodesupplyco/outboard-models`, `claude-haiku-5-5`). It
replaced `agents[].decisionModel`, which is read no more and
leaves the file with the next save in Settings. For a `builtin` agent
with the writer set up, a mention on a corpus field of a page entry, or
on an element that is or sits in a block and shows no field
(`anchor.block: { entry, id }`, the nearest `data-block` and the entry
its own fields name), is put to the quick model before anything
else; not a chat, a new-page request, a review item, a marked area, a
comment with files attached or a request over 1,000 characters. It is
one call of the writer's `turn` at low effort, with no conversation
after it. The user message is JSON: `request`, `page`, `commentLeftOn`
(`block`, `is`, and `line`/`lineIs` when the comment points at one line
of it), `earlierInThread`, `around` (each block from the pinned one out
among its siblings, by id and name) and `content`: the top-level section
the comment is in when its JSON is 12 KB or less, else the pinned block
alone. Its tools are `edit_block { id, block, said }` (the block as it
should now be, whole), `remove { id, field?, said }` (`field`: one key
of the block, or `attrs.<key>`), `move { id, after, said
}` (`after`: a sibling's id, or null for first) and `hand_off { why }`.
Outboard reads the turn only when it is exactly one tool call, on an id it
was shown, with a reply (`said`); it then makes the change on the
content as read (`replaceBlock`, `removeBlock`/`removeField`,
`moveBlock` in `@nocodesupplyco/outboard-data`: the block keeps its id and type, the page
must still parse, no id twice) and, when that holds, commits the content
and the agent's done reply (`said`) together, one commit as the agent,
with `change` on the reply and `agent.timing` steps `read` and `quick
turn`. The reply resolves the thread unless the tool call carries
`check: true` (the model chose words or made a judgement someone should
look at), and its after picture follows in a `Picture for #n` commit as
a full run's does: taken here, or where the host runs an
agent's long work (`AgentJob.picture`, the reply's id; `outboard.work`'s
fourth argument). `change` is what a page can show at once: `{ kind: "remove",
entry, id, field? }`, `{ kind: "move", entry, id, after }`, or `{ kind:
"edit", entry, id, set?, drop? }`, where `set` maps each plain line of
the block whose words changed to its new words (`title`,
`attrs.badge`, a text's `content` when it has no marks) and `drop`
lists each taken out; the block itself is not kept in the thread. A new
thread's turn is asked for while the comment's own commit is written,
and the POST answers as soon as both are back: with the thread
as the quick turn left it where the agent's commit lands within 300 ms
(a local repository), else with the thread as saved and `coming`, the
same `change` about to be committed, which is never saved; the overlay
shows it on the page at once and the reply follows on the next poll. The
change is applied to the content as it is when the commit is made. A
reply in a thread waits up to 8.5 s for the quick turn and answers with
the thread as it left it. Otherwise (a hand-off, words and no tool, a
change that can't be made, an error, no answer in 8 s) nothing is
written and the request goes to the thinking model (`agents[].model`) as
before.

A question goes the same way: a fifth tool, `answer { said }`,
replies in words and changes nothing, for a question the turn can answer
from what it was shown. Its reply is the agent's done reply alone, in a
`Reply on #n` commit, with no `change`, no after picture, and the thread
left open. A mention pinned to no content (a message, a comment on the
page as a whole, `anchor` null or with neither `field` nor `block`) is
put to the quick model only when its request reads as a question (it
ends in `?` or starts with a question word); the user message is then
`request`, `page`, `pageTitle?`, `earlierInThread` and a `note` that the
thread is all it sees, with no `commentLeftOn`, `around` or `content`,
and `answer` and `hand_off` are the only tools it may use. No thread
whose people's comments hold a link goes to the quick turn: the full
agent reads those links before its first turn. `GET /api/settings` carries `models: { thinking, quick }`: for
each, the writer's provider name, the default model, whether it is set
up, its key variable and the models a form offers.

When a thread queues a builtin agent (a mention, a page request, a reply
that mentions it again or asks a thread it follows for more), Outboard starts it in the background (`Claude
started on #n`), then runs a tool loop with the model: `list_files`,
`read_file` (`live: true` reads the live site's version), `search_files`,
`edit_file` and `write_file` (each write one commit as the agent on the
scope's branch, its subject naming the thread), `read_page` (the page's
text), `view_page` (a screenshot; the thread's page framed as the comment
saw it), `inspect_element` (what the browser made of a selector's
elements — count, box, computed styles, the gap to their neighbours, the
rules that apply, stylesheets that failed — through the capturer's
optional `inspect`), `check_content` (the validator; a commit to a corpus file answers with it already), `bring_in_live_changes`
(in a release: the live branch merged in), `release_pages` (the
release's pages; `add` and `remove` change the hand-added ones), `run_qa` (`{ path? }` or `{ release: true }`: §7's QA in the thread's scope, its findings filed as the agent, its report in words), `use_attachment` (a file someone attached committed into the repository; the first message shows the model each attached picture, PDF and text file, an Office file's words, and the Google files the comments link to), `read_link` (a link's words, or a PDF or picture: a page, any Google share link through its export address), and `reply` (`done`, `question` or `progress`). A `done` reply that changed something carries an
after picture — the thread's page at the comment's viewport and scroll,
unless the agent names another page or an element; one that committed
nothing carries none unless it names one — and `resolve: true`
resolves the thread as the agent when the request was clear and it saw the
change work; anything it judged, assumed or couldn't see stays open.
The reply is posted first and the picture taken after, added to that
comment in a commit of its own (`Picture for #n`); a picture
`view_page` already took, with nothing committed since, goes with the reply. A
done reply after a commit whose after picture is byte-for-byte the page as
it was when the run began (taken then, only when the draft's newest build
showed) is answered once with what to check: refused when the
picture was in hand, and otherwise the thread goes back to working, and
unresolved if this reply resolved it, while the agent looks again. The system prompt
carries the site's instructions (§1) in full and each skill the agent
keeps to by name, path and description; the agent `read_file`s a skill
when a request needs it. Writes never touch Outboard's own files,
the instructions or skills (an admin's, in Settings), build output or `.env`;
a `content` request writes only under the corpus. A stop without `reply`
becomes a `question`; a refusal the writer's fallback didn't rescue
or an error becomes a `question` saying so;
40 model calls at most. On start, and after a restart, a sweep picks up
queued requests and ones left `working` for over ten minutes.

Runs go side by side: each request starts as soon as it is
queued, however many others are running on the same release. Three rules
keep them from colliding. A thread is picked up only over its file as
read, so of two hosts starting it one wins. A request pinned to the same
element as one being worked (the same field or block, a field inside the
pinned block, the same source position, else the same selector on the
page) stays `queued`, and the run ending hands it on. And every write a
run makes names the file as the run read it (the store's `was`): a file
another run changed meanwhile is never written over; `edit_file` makes
its replacement again on the newer file, and `write_file` answers the
model to read it again. On a Worker each run is a Workflow instance
(`OutboardAgent`, bound as `OUTBOARD_AGENT_WORKFLOW`) rather than a queue
message, as a queue starts one consumer and adds more only after a batch.

### The hosted store and each person's release

`githubStore({ owner, repo, token | app: { appId, privateKey,
installationId }, branch?, defaultBranch?, apiUrl?, refTtlMs? })` is the
store over GitHub's REST API (Web Crypto and `fetch` only): reads by tree
and blob cached by sha, a commit is blobs → tree → commit → a fast-forward
ref update (a lost race is a 409), `merge` is `POST /merges` (the person is a
`Co-authored-by:` trailer), and `proposals` are pull requests. A write
GitHub refuses by a branch rule (protection or a ruleset) is a 409 that
says the branch is protected and who can let Outboard bypass the rule.
A store that
can't check out keeps each person's active release in an `outboard_release`
cookie (set by creating or activating a release; cleared by publishing it),
so two people work in two releases at once. Without the cookie a person is
in the deployment's own scope: `branch` (the deployment's branch, from the
host's environment) when it is an unpublished release's, else `main`.

What a hosted request waits on is round trips to GitHub, so the store
makes few. Every branch's head comes from one listing
(`matching-refs/heads`, one page), kept `refTtlMs` (default 2000; 0 asks
every time); what the store writes it knows at once, another writer's
change shows within that moment, and a write reads its branch's head fresh
(a fast-forward can't overwrite anyone's work). Two commits compare once,
kept by their shas. A repository with more branches than one page lists
is not listed whole again for five minutes: the branches under a
prefix (`matching-refs/heads/outboard/`) are listed and kept the same way,
any other branch is asked after by name, and what was asked after one at
a time is asked after together from then on. Readers after the same
commit, tree or file share one round trip. A host may keep what never
changes past an instance's life (`objects: { get(key), put(key, value) }`
on the store, and on `createOutboard` for the store it sets up from the
environment): a commit's tree, a whole tree listing and a file of
up to 256 KB read on its own, each under `<owner>/<repo>/<kind>/<sha>`,
asked before GitHub and best effort both ways. It holds what the
repository holds, so it is the host's own, where no request reads it; a
Worker's is its Cache API (`cloudflareOptions()`). `prefetchAcross` reads one file
from each of several branches in one query (`object(expression:
"<commit>:<path>") { ... on Blob { oid text isBinary isTruncated } }`), so
the releases' records cost one round trip and no tree. `prefetch` reads text files a hundred at a time
through GraphQL (`object(oid:) { ... on Blob { text isBinary isTruncated
} }`); a binary or truncated file, or a failed query, is read alone. The
corpus view and the content check prefetch the corpus they read, and the
check is kept by the corpus's tree and the day. Where the store gives
`ids`, the corpus view keeps text by content id, shared by every branch it
holds, so a draft reads only the files it changed; the inbox keeps parsed
threads the same way and re-reads only those that changed. Work one request starts
and another joins (a lookup, Outboard's setup, the site crawl) is joined for
at most 10 s, and a write waits at most 60 s for the one before it: a
Worker drops a cancelled request's I/O, and what it started never settles.

A deployment sets itself up from its environment: `OUTBOARD_GITHUB_REPO`
(`owner/repo`) with `OUTBOARD_GITHUB_TOKEN`, or `OUTBOARD_GITHUB_APP_ID`,
`OUTBOARD_GITHUB_APP_PRIVATE_KEY` and `OUTBOARD_GITHUB_APP_INSTALLATION_ID`, is
the GitHub store; `OUTBOARD_DEFAULT_BRANCH` is its `defaultBranch`, and its
`branch` is `OUTBOARD_DEPLOY_BRANCH`, else `VERCEL_GIT_COMMIT_REF` or
`CF_PAGES_BRANCH`. With no checkout the corpus is a repository path (the
`corpus` option or `OUTBOARD_CORPUS_ROOT`, else `outboard`) read only through the
store, present when the default branch holds its `corpus.config.json`. A
site's build ships `loader.js`, `overlay.js` and its chunks, `capture.js` and the font as
static files under the base path. `handle(request, { waitUntil })` hands
the host every piece of work Outboard starts after answering (the built-in
agent, auto-tagging); `hostWaitUntil(locals)` finds Cloudflare's or
Vercel's.

On a host whose requests stop soon after they answer, the
built-in agent's runs are dispatched: `agentDispatch({ thread, origin, sent })`
hands one off, and `outboard.work(thread, origin, sent)` runs it where it lands,
if the thread still waits for it (or a run on it stopped half done, ten
minutes ago). `@nocodesupplyco/outboard/cloudflare`'s `withOutboard(handler,
outboard)` is a Worker that starts each run as an instance of the
`OUTBOARD_AGENT_WORKFLOW` Workflow (the `OutboardAgent` class the Worker
exports from `@nocodesupplyco/outboard/cloudflare/agent`; a run that fails
is tried twice more), reads
the site's own pages from its `ASSETS` binding, and keeps the repository's
unchanging objects in the Worker's cache (nothing to bind). A host that names a
branch's build by address, not by a GitHub deployment, sets
`OUTBOARD_PREVIEW_URL` (`https://{branch}-site.example.workers.dev`): the
GitHub store's `previewUrl`. With it, `OUTBOARD_RELEASE_URL`
(`https://{branch}.example.com`, the store's `releaseUrl`) names where
people open a release on the site's own domain: a `Preview`'s `url` is
then that address and its `reads` the build's, which Outboard itself
keeps reading. Only an alias starting `outboard-` has such an address.
A router Worker with no assets
(`@nocodesupplyco/outboard/cloudflare/router`) holds the wildcard route:
a request at a host starting `outboard-` it hands to the site's Worker
(its `OUTBOARD_SITE` service binding) at `<base>/~release<path>` with
`X-Outboard-Release-Origin`; any other it fetches on as it came.
`withOutboard` on the live deployment passes what it is handed, at a
release's address only, on to the build, and the build answers as if
asked there, believing the header only when it is the one address its
own maps to. The route is never the site's own Worker's: its static
assets answer before its code. `{branch}` is `previewAlias(branch)` —
lowercase letters, digits and dashes, starting with a letter, fitted to
its DNS label (a name too long is cut and told apart by four hex digits
of its hash). The preview says which commit it serves at its own
`GET <base>/api/build` (the store's `previewBuild`): the build's
commit is `OUTBOARD_DEPLOY_COMMIT`, else `WORKERS_CI_COMMIT_SHA`,
`VERCEL_GIT_COMMIT_SHA` or `CF_PAGES_COMMIT_SHA`, and the Astro
integration bakes it in with the branch. Serving the head commit is a
current preview; serving another, the head's build is under way — or
failed, when the host's check runs on it say so (`previewCheck`, by
default Cloudflare's). A token GitHub won't show checks to (a
fine-grained one has no such permission) reads none, and the preview's
own answer stands. A preview that renders on request (`onRequest`)
stays current while only the corpus's content files change (its `.json`
and `.md`, not `assets/`), as it does for Outboard's own files: the
store's `previewContent` names the corpus. The content
check reads the branch's corpus in memory (the validator over
`CorpusFiles`); a file that isn't text only has to be there.

### A draft's preview, rendered on request

`outboard({ drafts: "on-request", defaultBranch })` in the Astro integration
makes every build of a branch other than `defaultBranch` (else
`OUTBOARD_DEFAULT_BRANCH`) a server build: no page is prerendered, and a
middleware renders each one inside `withCorpus(files)` (`@nocodesupplyco/outboard-data`),
`files` being `outboard.draftCorpus()` — the deployment branch's corpus at
its head, read fresh through the store (`head(branch, { fresh: true })`,
then `Corpus.on` by that commit, its blobs kept by hash). Every
`openData()` and live-collection read in the page sees it. When the
branch can't be read the build's own copy stands in
(`virtual:outboard/corpus`, the corpus's content files as built).
The page carries `<meta name="outboard-content" content="<commit>">` and
`Cache-Control: no-store`. The live deployment stays static; without a
known live branch, every build is static.

The overlay reads the meta as the commit its content is from: the
instant layer swaps only what came after it, and what it can't swap
(a block added, a new entry, an attribute) reloads the page as soon as
the person isn't in the middle of something, never twice for the same
content (`sessionStorage`). Code changed since the build still waits for
the build. A save that the page can't show reloads it the same way.

### A release's preview

On a hosted site a release's pages render only on its preview build: the
build the site's host (Vercel, Netlify, Cloudflare Pages …) makes of the
branch and reports to GitHub as a deployment. `store.preview(branch)` →
`Preview = { url: string | null, current: boolean, state: "ready" |
"building" | "failed" | "none" }`: `url` is the newest finished build's
address, `current` whether it has the branch's head commit, `state` the
head commit's build. The GitHub store reads the Deployments API (the head
commit's deployments, else the last five commits'), or with `previewUrl`
the host's check runs and the address it names, kept ten seconds;
null when the host reports no builds.

`store.buildLog(branch)` → the error lines of the branch's failed build,
or null. GitHub carries a build's outcome and a link to the host's page
for it, never its output, so the lines come from the host's API with a
token the site's owner added: on Cloudflare, `OUTBOARD_CLOUDFLARE_TOKEN`
(Workers Builds Configuration, Read; a user token) and `GET
/accounts/<account>/builds/builds/<build>/logs`, the ids taken from the
failed check's `details_url` and used only when that is a
`dash.cloudflare.com` build link. At most 3,000 characters, from the
first line that names an error. `pagesOf` adds them to its `PageSource`
as `log`, and the built-in agent's `read_page`, `view_page` and
`inspect_element` say them once per failure, after the note that the
pages shown are an older build's. No route returns the log or the token.
Without the token, null.

- `GET /outboard/api/session` adds `hosted` (no checkout), `preview` (the
  active release's, or null) and `changed` (how many of the site's files
  the active release changed, Outboard's own not counted; null on general
  feedback), and `live`: the live site's origin — `site.url`'s,
  else a hosted deployment's own; null in a checkout that names no site.
- `POST /outboard/api/releases/<slug>/activate` takes `{ path? }` and returns
  `{ active, go }`: `go` is the target's `/outboard/auth/callback` link with a
  handoff token (below) when the scope lives elsewhere — a release's
  preview, or the site for `main` — else null.
- `GET /outboard/handoff?scope=&path=` — signed in: to where the scope lives,
  signed in there. 303 to the target's `/outboard/auth/callback` with a
  handoff token `{ typ: "handoff", email, next, aud, scope, from, exp }` (one
  minute; `aud` the target origin, which only the target's callback
  accepts; the callback also sets `outboard_release` to `scope`). When the
  scope lives here (or nowhere else), it sets the cookie and 303s to
  `path`. Signed out, it 303s to sign-in with this same handoff as `next`.
- `GET /outboard/api/gate` → 204 when the request carries a session, or a
  `outboard_pass` cookie (`{ typ: "pass", aud, exp }`, ten minutes, signed by
  the live Outboard) whose `aud` is the origin it was asked for; else 401.
  What a release preview's lock asks: on a deployment of a
  `outboard/content/…` branch with `OUTBOARD_URL`, `outboard.gate(request)` runs
  before the site's own pages (the Worker's `withOutboard`, `outboard
  serve`, the Astro integration's middleware on a release's build, a Next
  app's `proxy.ts` through `@nocodesupplyco/outboard/next/gate`) and
  answers null to go on, 303 to `<base>?next=<path>` for a signed-out page
  request, 401 for anything else, 503 when the live Outboard can't be asked.
  A yes is kept a minute per session cookie; Outboard's own paths are never
  gated. The live Outboard's own reads of a page (the agent, QA, the
  new-page shell) and its pictures (`CaptureRequest.cookies`) carry its
  pass for that page's origin.
- `GET /outboard` asked at a release's preview (forwarded with a `outboard/content/…`
  branch from an address other than the live site's) by someone not
  signed in there 303s to the live site's `/outboard/handoff?scope=&path=`,
  `path` its `next`: a passkey belongs to the live site's name
  and links lead there, so that is where people sign in. On the live
  site, someone signed in whose `next` is `<base>/handoff?…` goes straight
  on to it. Targets are only places Outboard itself knows: the site's URL, or a
  preview the store reported. Only the live Outboard signs and verifies
  (below).
- The built-in agent reads, views and captures a hosted draft's pages on
  its preview, waiting (up to four minutes, `previewWaitMs`) for the build
  of the branch's head commit, and once per commit: a wait that ran out
  isn't repeated until the run commits again. A tool result says
  when the pages aren't the newest. When everything the run changed is corpus text (no code, no
  asset, no merge) it doesn't wait: it reads and pictures the
  draft's newest build with the content changed since swapped in, as
  every signed-in overlay shows it — `read_page` adds what changed from
  the corpus, and `view_page`, `inspect_element` and the done reply's
  after picture load Outboard's `live.js` into the page (the capturer's
  `script`, which fails with `CaptureIncomplete` when the page can't show
  all of it word for word, and then the agent waits for the build as
  before). On a preview that renders on request a change of
  corpus text leaves the preview current, so the agent reads and pictures
  it there at once, a block added or a new entry included. QA checks a hosted release on its newest finished build, and
  says so when that isn't the newest change.
- General updates (scope `main`) draft on a hosted store: edits,
  saves and agents' commits for `main` go to the standing branch
  `outboard/general`, made from the live branch when first needed and brought
  up to it while it holds no changes of its own. The session's `release`
  for `main` is `{ slug: "main", name: "General updates", branch:
  "outboard/general", published: null, publishes, draftSince }` (`draftSince`, in the session only, is the draft's oldest own commit's
  time after the last discard or move that left it empty, null while it
  holds no change); `…/releases/main/changes`,
  `/publish` and `/update` work as for a release, and Publish leaves it
  open. Threads for `main` stay on the live branch. Locally `release` is
  null for `main` and its changes are the checked-out branch's.
- `GET /outboard/api/releases/<slug>/changes?pages=1` → `{ pages: [{ path,
  status: "added" | "modified" | "deleted" | null, kept, comments }],
  sitewide }`: every page in the release — the pages it changed,
  from the same reading as the review; the pages commented on in it
  (general updates: those with an open comment; chat messages never);
  the pages added by hand (`kept`) — changed and commented ones by path,
  then hand-added ones in order, all arranged by `order`; `comments` counts open ones — and how
  many of its changes no one page shows.
- `POST /outboard/api/releases/<slug>/pages` takes `{ add?: string[],
  remove?: string[], order?: string[] }` and returns `{ pages, added,
  removed }`: the hand-added list after one commit as the person (none
  when nothing changes). `order` replaces the arranged order; a
  page taken out leaves it. An editor's role; Outboard's own paths are dropped; a published
  release refuses (409). A changed claim counts as a
  change to every page citing it, a stat as much as a sentence; site-wide
  only when no page does or a global cites it.
- The overlay: picking a release follows `go`. While the active release's
  newest build is on another origin, the overlay goes there itself once
  the person isn't typing — a release always shows on its own build.
  The dock's label reads Live, Draft or Building from `changed`
  and `preview`. A change's Preview goes through the handoff on a hosted
  site.

### One Outboard for every deployment

The live deployment runs Outboard; every other deployment of the site — a
release's preview, a branch build, a static host — keeps a thin hook, a
stable contract a branch carries unchanged:

- `<base>/loader.js` (§4) and `GET <base>/api/build` (its own build), which
  it answers itself;
- everything else under `<base>` forwarded server-side to the live Outboard
  at `OUTBOARD_URL` (option `outboardUrl`): the method, path, query, body
  and headers (hop-by-hop ones aside), plus `x-outboard-forwarded-origin` (the
  address the browser asked at), `x-outboard-branch` (the deployment's own
  branch), `x-forwarded-host` and `x-forwarded-proto`; redirects are not
  followed, and the answer — status, headers, every `Set-Cookie` — goes
  back as it is. The browser never leaves the deployment's address, so its
  cookies stay its own.

A deployment forwards when its own origin isn't `OUTBOARD_URL`'s;
without the variable every deployment is its own Outboard, as before. A
request that already carries `x-outboard-forwarded-origin` is never forwarded
again (508). The live Outboard answers a forwarded request as if asked at the
forwarded address — its origin check, its cookies, a handoff's `aud`, the
pages search and the agent read — only when that address is one of the
site's own: the site's URL, `OUTBOARD_URL`, or a match for
`OUTBOARD_PREVIEW_URL`. Any other address it answers as itself. A host's own
rewrite rule (`/outboard/* https://live/outboard/:splat 200`) is a forward too:
the live Outboard reads its `X-Forwarded-Host`, and answers `GET /api/build`
asked on another deployment's behalf with `{ branch: null, commit: null }`.
Without a release cookie, the forwarding deployment's branch is the active
release. Settings, users, secrets and the agent's queue are the live
Outboard's alone: a preview needs none of them, and a release's own changes to
Outboard's files apply once it is published. On a Worker, Outboard's requests go
straight to Outboard (`withOutboard`), and its files reach the Worker with
`"run_worker_first": ["/outboard/*", "!/outboard/loader.js"]`; the live
deployment serves them from its assets.

## 8. Static mode

### Setting up

`outboard init --email <you> [--name] [--site] [--dir .] [--url]
[--root] [--no-commit]` — inside the site's git repository: writes
`<root>/outboard.json` (site name from `--site`, else the `<title>` of
`<dir>/index.html` before its suffix, else the folder's name; one agent,
`claude`; the three built-in roles; the default tags) and `users.json`
(the email as `admin`, the name from `--name` or git's `user.name`),
adds `.outboard/` to `.gitignore`, and commits those files as git's user.
Without `--url`, `site.url` is the dev address of the framework the
nearest `package.json` names (Astro `http://localhost:4321`, Next.js
`http://localhost:3000`), else `serve`'s `http://localhost:4400`. Where
`outboard.json` is already there (a template ships it) and `users.json`
is missing or names nobody, init keeps the settings and writes
`users.json` only; with anyone in `users.json` it refuses.
Refuses outside a git repository, and without an
email. `outboard serve` with neither `--dir` nor `--proxy` serves the
working directory.

### Source annotation

`serve({ dir })` inside a git repository: an HTML page requested with the
`outboard_on=1` cookie is served with `data-outboard-src="<repo path>:<line>:
<column>"` after each element's name (head, script, style and SVG
internals skipped; nothing else changes), `Cache-Control: no-store`,
`Vary: Cookie`. Without the cookie the file is served as it is. The
walker is `server/markup.ts`'s, shared with the Astro integration,
which runs it in Astro mode (frontmatter skipped, components left alone,
`{…}` inside tags). `OutboardOptions.pagesDir` is the repo-relative folder of
the site's pages (`serve` sets it from `dir`).

### Edit mode on a site without a corpus

The overlay marks every visible element whose content is words alone (a
`<br>` allowed) while editing; a save is

| Method · path | Body | Returns |
|---|---|---|
| `PATCH /outboard/api/text` | `{ page, before, after, src?, tag? }` | `{ ok, file, line }`; one commit `Edit <file> · line <n>` as the person on the active release. The file is `src`'s, else the page's HTML file, else (a built Astro or Next page carries no `src`) the page's route file, else the one template (`.astro`, `.jsx`, `.tsx`) in the repository where a single element shows `before`; `tag`, the element's tag on the page, settles several |
| `POST /outboard/api/rewrites` | `{ text, kind?: "plain" \| "inline" \| "label", ask?, within?, page?, context?, shown? }` | `{ options: string[] }` — Edit mode's Suggest: up to three other ways to say `text`, from the writer's quick model (the default agent's `quickModel`, else the writer's); `inline` is inline Markdown whose links are kept. Nothing is written. A role that edits; 503 with no writer, 429 past 20 a minute per person, 502 when none come back. The session says `rewrites: true` when it is offered |

The file is `src`'s (an `.html` path, never Outboard's own) or the page's
(`/` → `index.html`, `/a` → `a.html` or `a/index.html`, under `pagesDir`).
The element is the one at `src`'s line and column when it shows `before`
(whitespace collapsed, entities decoded), else the only one in the file
that does: 409 when several do, 404 when none does (markup inside, or a
script writes it). The new words replace the old, HTML-escaped, keeping
the content's leading and trailing whitespace. 400 for empty words, 403
for a role that doesn't edit, 409 on a site with a corpus (fields are
edited there).

The same route edits words hard-coded in a template — an `.astro`, `.jsx`
or `.tsx` file named by `src` — read the way the template walker reads it
(an element whose content holds a `{…}` expression is never words), with
`{` and `}` in the new words written as `&#123;` and `&#125;`.

### Next.js

`@nocodesupplyco/outboard/next`: `outboard(options)` returns `GET`, `HEAD`,
`POST`, `PUT`, `PATCH`, `DELETE` and `OPTIONS` handlers for
`app/<base>/[[...path]]/route.ts` (one Outboard per process and base path,
kept across Next's reloads in dev; 404 for what Outboard doesn't answer).
`withOutboard(config)` returns the config with a Turbopack rule for
`*.tsx` and `*.jsx` (condition: not foreign, development) and a webpack
`pre` rule in dev, both running `dist/next/loader.js`, and with
`@nocodesupplyco/outboard` in `serverExternalPackages`; the site's own rules and
`webpack` function are kept. The loader parses with Next's compiled Babel
parser (`next/dist/compiled/babel/parser`, else `@babel/parser`) and adds
`data-outboard-src="<repo path>:<line>:<column>"` after the name of every
intrinsic element (head, script, style and SVG internals skipped; never a
component); a file Babel can't read passes through unchanged. The loader
script is the site's own tag.

### The release view on a static site

A changed `.html` file reads as content: `{ kind: "page", entry: null,
title: <its title before the suffix, else the page's name>, path, items }`,
where items are its blocks — `Page title`, `Page description`, then each
`Heading`, `Paragraph`, `List item`, `Quote`, `Caption`, `Table cell`,
`Term`, `Description`, `Summary`, `Option`, and a `Link`, `Button` or
`Label` outside those, and a plain container's words as `Text` — aligned
by their longest common run and paired by kind (`changed`), else `added`
or `removed`; at most 20. The file is also a code change only when its
markup changed beyond the words. With `pagesDir`, a page's `path` is its
place there (`blog/index.html` → `/blog`).

The overlay counts a release's changes, and a thread's, as distinct
files, and lists a page that is both content and code once, under
content, with the file's line counts; a new entry's words read
without "Added" on each line.

### The overlay's size

On a `(pointer: coarse)` screen whose page is laid out more than 15%
wider than the device (`documentElement.clientWidth` over the screen's
width in that orientation), the overlay multiplies every pixel length of
its stylesheet, and the lengths its code places, by that ratio (at most
4), and judges "compact" by the device's width.

