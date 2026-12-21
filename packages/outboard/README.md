# @nocodesupplyco/outboard

Outboard puts comments and editing on top of your live site. People sign in
on the site itself, pin a comment to the thing they mean, change words in
place, and gather changes into a release that has its own preview and
publishes when they say so. Mention an agent in a comment and it makes the
change and replies with a screenshot; any MCP client can do the same work.
Everything Outboard keeps (comments, people, settings, releases) is a file
in an `outboard/` folder in your own git repository, and every change is a
commit. There is no database and no outside service to run.

> Outboard is at 0.1.0, an early release. While it is 0.x, file formats,
> options and routes may still change between minor versions. The
> [changelog](https://github.com/nocodesupplyco/outboard/blob/main/CHANGELOG.md)
> says what changed.

## Try it

In your site's folder, with Node 20 or later:

```sh
npm create outboard
```

It asks for the email you will sign in with, installs this package, runs
`init`, and adds Outboard to an Astro or Next.js site's own files (left
uncommitted, for you to read). It ends by saying how to start the site and
where to sign in. To answer ahead of time: `npm create outboard -- --email
you@example.com`.

### By hand

The same steps, one at a time, in your site's git repository:

```sh
npm i @nocodesupplyco/outboard
npx @nocodesupplyco/outboard init --email you@example.com
```

`init` writes `outboard/outboard.json` (settings) and `outboard/users.json`
(you, as admin) and commits them. Then add Outboard to the site, one of
three ways.

**A folder of HTML, or any server you already run.** Nothing to add:

```sh
npx @nocodesupplyco/outboard serve                                 # this folder, on http://localhost:4400
npx @nocodesupplyco/outboard serve --proxy http://localhost:3000   # in front of another server
```

**Astro** (7 or later):

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import outboard from "@nocodesupplyco/outboard/astro";

export default defineConfig({
  integrations: [outboard()],
});
```

**Next.js** (16 or later, the app router):

```ts
// app/outboard/[[...path]]/route.ts
import { outboard } from "@nocodesupplyco/outboard/next";
export const { GET, HEAD, POST, PUT, PATCH, DELETE } = outboard();
```

```js
// next.config.mjs
import { withOutboard } from "@nocodesupplyco/outboard/next";
export default withOutboard({ /* your config */ });
```

```ts
// proxy.ts
export { proxy } from "@nocodesupplyco/outboard/next/gate";
```

and `<script src="/outboard/loader.js" defer />` inside `<body>` in
`app/layout.tsx`.

Start the site (`serve`, `astro dev` or `next dev`), open `/outboard` on it
and sign in with the email you gave `init`. On your own machine the sign-in
link shows on the page. Then save a passkey under Settings › Profile.

The command is always `npx @nocodesupplyco/outboard`. The bare name
`outboard` on npm is another project's package.

Working starters for all three are in
[`examples/`](https://github.com/nocodesupplyco/outboard/tree/main/examples).
More on each binding is under [Bindings in detail](#bindings-in-detail).

### What runs on your machine is for development

Started this way, Outboard keeps everything in the git checkout it runs in.
That is for development and staging, not for a live site:

- Changes made outside a release ("General updates") are committed straight
  to the checked-out default branch. There is no publish step for them.
- Starting or switching a release switches the checked-out branch.

A live site for a team uses the GitHub store instead: set
`OUTBOARD_GITHUB_REPO` and Outboard reads and writes the repository through
GitHub, with no checkout. There, General updates are a draft too, and
publish like a release. See [Hosting it for a team](#hosting-it-for-a-team).

## How it works day to day

- **Comment.** Turn on commenting from the dock, click an element (or
  select some words) and write. The comment is pinned to that element, with
  a screenshot of what you saw. Mention a teammate or an agent with `@`.
  Comments can be tagged, resolved and reopened. The Chat tab holds the
  release's conversation: pinned comments and plain messages in one list.
- **Edit.** Edit mode changes words in place, one commit per change. On a
  plain HTML site it edits the page's own file. On a site that keeps
  structured content in `outboard/content/`, the Content panel also lists
  every page and entry and opens each in a document-like editor. Two
  people's saves to one entry merge field by field and paragraph by
  paragraph.
- **Search and new pages.** ⌘K (or the dock's search button) finds pages,
  content and words on every page, and starts a new page: describe it and
  an agent builds it.
- **Releases.** A release is a named set of changes on its own draft (a
  git branch, `outboard/<slug>`). On a hosted site it shows on the preview
  your host builds of that branch. The release view lists its changes in
  plain words, grouped into content and code.
- **Publish.** Publish runs the content check, then merges the release
  into the live site. On the GitHub store a release is also a proposed
  change (a pull request) you can review on GitHub.
- **Roles.** Each person in `users.json` has a role. Roles decide who
  edits, what an agent may change when they ask it, who publishes and who
  manages settings. The defaults are Admin, Editor and Commenter.
- **QA.** Checks a page, or every page a release changed, and files each
  finding as a comment.
- **Inbox.** Mentions, replies and anything an agent puts up for review.
- **Views.** A phone-sized or desktop-sized preview of the page, and a
  canvas that lays a release's pages side by side.
- **Who's here.** Faces of the people on the site now, and an outline on a
  field someone else is typing in.

Signed-out visitors load only a loader script of under 1 KB. The overlay
loads for a signed-in browser.

## Collections: posts, tags and other fields

A site that keeps posts as Markdown files (an Astro content collection, a
docs folder) tells Outboard where they are, in `outboard/outboard.json`:

```json
"collections": {
  "blog": {
    "path": "src/content/blog",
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

Each file under `path` (`.md`, `.mdx`, `.markdown`) is an entry in the
Content panel. It opens with its frontmatter as fields above the body:
a date is a date picker, true or false a switch, a list of words tokens
you add and take away (with the collection's other tags offered), a
choice a menu, and a reference a picker that shows entries by title and
stores each by its file's name. A save is one commit to that file, as
the person, on the active release; the YAML keeps its comments, order
and quoting, and a part nobody changed stays byte for byte.

`fields` is optional. Without it, every key still shows, edited as its
value suggests (a number, a switch, a `YYYY-MM-DD` date, a list of
words); with it, declared fields come first, a field an entry lacks
shows empty so it can be filled in, and `required` and `options` are
held on save. **To add a field**, add one line to `fields` and use the
key in the site's template; nothing else in Outboard changes. An agent
asked to "add a subtitle to blog posts" does the same two things.

Field types: `string`, `number`, `boolean`, `date`, `list` (of strings,
or `"of": "number" | "date" | "entry"`), `entry` (with `collection`), and
`options` on a string or a list of strings. `route` says where an
entry's page is (`:slug` is the file's name), so the Content panel can
open it. No content model of Outboard's is needed for any of this: the
files stay where the site's build reads them. On a site with an Outboard
Data corpus, a collection declares the same `fields` in its
`collection.json`.

## Agents and MCP

Outboard serves MCP at `POST /outboard/mcp`. Any MCP client that speaks
streamable HTTP can connect: Claude, ChatGPT, Claude Code, Codex, Cursor
and others. No model key on the server is needed for that. The built-in
agent is optional and needs a key.

### The built-in agent

With a key set, Outboard works an agent's requests itself, so nobody needs
a coding agent running:

```sh
npm i @anthropic-ai/sdk          # not installed with Outboard
export ANTHROPIC_API_KEY=…
```

A built-in agent reads the thread, the page and the repository, edits
content first and the site's code when the asker's role allows, commits
each change under its own name on the release's draft, runs the content
check, and replies with a screenshot. The same key turns on auto-tagging
of new comments, QA's proofreading and Edit mode's suggested rewrites.
Without it a keyword tagger tags comments, and agents wait for a session
connected over MCP. Agents connected over MCP need neither the package nor
the key.

For someone who manages Outboard, a built-in agent also changes Outboard's
own settings when asked: it sets up or changes agents, tasks, skills,
prompts and the theme, with the same checks Settings makes ("@claude set
up a task that checks every page for broken links each Monday").
Settings › Ask an agent opens the chat with the agent named and an
"Outboard settings" chip on the message. People,
roles and `outboard/mods/` stay out of its reach, and a task's own run
never changes settings.

Agents are listed in `outboard.json`:

```json
{
  "agents": [
    { "id": "claude", "name": "Claude", "context": "…", "runtime": "builtin", "model": "claude-sonnet-5-5", "quickModel": "claude-haiku-5-5" }
  ]
}
```

- `runtime` is `builtin` (Outboard does the work; the default once the key
  is set) or `session` (a coding agent connected over MCP works the queue).
- `model` is the agent's thinking model. The default is `claude-sonnet-5-5`,
  or what `OUTBOARD_WRITER` names.
- `quickModel` gets one turn on a comment left on a part of a page's
  content, with that block and the request and nothing else. A clear, small
  change (new words, a line or block taken out, a block moved) is made
  there and then. Anything else, or no answer in 8 seconds, goes to the
  thinking model. The default is `claude-haiku-5-5`; `"off"` turns it off.
- `context` is the agent's standing brief, edited in Settings › Agents.

Screenshots from a built-in agent need a browser: `playwright-core`
installed beside Outboard on a server, or Cloudflare's browser binding on a
Worker.

To use another vendor's model, connect that vendor's agent over MCP with
`"runtime": "session"`.

### Instructions and skills

Outboard keeps no instructions of its own. Every agent follows the files
coding agents already read at the repository's root: `AGENTS.md` (or
`CLAUDE.md`), read before every request, and skills in
`.claude/skills/<name>/SKILL.md` (or `.agents/skills/…`), each with a
`description` saying when to use it. Settings › Skills lists them, and an
admin edits them there: each change is a commit on the active draft. An
agent's Skills setting picks which of the site's skills it reads.

### Connect your AI, as you

Settings › Connect your AI gives one address for Claude or ChatGPT: add it
as a custom connector. The app finds Outboard's sign-in from the
endpoint's 401, registers itself, and sends you to Outboard's own sign-in
and a consent page. Outboard is its own OAuth server and stores nothing
for it: codes and tokens are signed with `OUTBOARD_SECRET`, with PKCE
(S256) on every code. An access token lasts an hour and a refresh token 90
days from its last use.

On Next.js, add `app/.well-known/[...path]/route.ts` with
`export const { GET, OPTIONS } = outboard();` so the discovery documents
at the site's root reach Outboard. The Astro integration, `serve` and the
Worker route them already.

For a coding agent, the same page gives a setup with a key for Claude
Code, Codex (`~/.codex/config.toml`), Cursor (`.cursor/mcp.json`) or any
other client. For Claude Code:

```sh
claude mcp add --transport http outboard https://example.com/outboard/mcp --header "Authorization: Bearer <token>"
```

Either way the AI acts as you: every tool makes the requests the overlay
would, with your role's permissions, and every change is a commit by you.

| Tool | Does |
|---|---|
| `list_threads` | Comments across General updates and every release, newest activity first; narrow by scope, status, page (or `/blog/*`), tag, words, or `mine` |
| `get_thread` | One thread in full, its branch and page URL, and its screenshot |
| `comment` · `reply` | A new thread on a page, or a reply; a mention of an agent asks it |
| `resolve` · `reopen` · `tag` | On many threads at once, one commit each |
| `find_content` · `read_content` · `edit_content` | The site's words: find an entry, read it, and save a change as one commit on the draft |
| `list_releases` · `create_release` | The releases, with their proposed change, preview and open threads; a new one |
| `release_changes` · `publish` | The release view in plain words and its content check; Publish |
| `release_pages` | The pages in a release; add pages to it or take hand-added ones out |
| `qa_page` | QA on a page, or on every page a release changed |

A copied key lasts 90 days. Every token stops working when you leave
`users.json`, and Sign out everywhere refuses every token and connected
app issued before it.

A developer's own coding agent already has the repository, so it can read
`outboard/` directly and connect only to act. `init` adds a note saying so
to the repository's `AGENTS.md`.

### Connect an agent, to work its queue

When an agent's `runtime` is `session`, an admin gets its connect command
from Settings › Connect your AI, or from a terminal:

```sh
npx @nocodesupplyco/outboard token --agent claude --scope main --url http://localhost:4400
```

It prints the token and a `claude mcp add` command. `--scope` is a release
slug, `main`, or `*` (the default) for every scope. An agent's key lasts
90 days and works only while its agent is in `outboard.json`. Ending its
keys in Settings (or `"tokensFrom"`, an ISO time, on the agent) refuses
every key minted before then. In Claude Code, use the `work_queue` prompt.
Any other client calls the same tools:

| Tool | Does |
|---|---|
| `queue` | Threads waiting on this agent, oldest first |
| `get_request` | The whole thread, page URL, anchor (selector, source file and line, content field), the branch to commit on, and the screenshot as an image |
| `start` | Marks it `working` |
| `reply` | Posts the agent's comment (`done`, `question` or `progress`) with an optional screenshot (`{ url, selector }` or `{ data }`) |
| `post_review` | Puts a review item in people's inbox: a finding or a proposal |
| `release_pages` | The pages in a release; add pages to it or take hand-added ones out |
| `run_qa` | QA on a page or a release's pages, each problem filed as a comment |
| `capture` | A screenshot of a page or element. It loads only the site's own pages |

### Tasks

A task is saved words for an agent (Settings › Tasks, or `tasks` in
`outboard.json`). Run it by hand, on a schedule, or after something
happens. A scheduled run posts to General updates as the person who made
the task, and their role bounds it. `serve` checks the schedules every
minute. On a Worker a cron trigger does. On any other host, signed-in
traffic does, or call `POST /outboard/api/tasks/tick` from a timer.

### From Slack

Give the site a Slack app and people can ask its agents from Slack:
"@Outboard tighten the pricing page's intro". The agent does what it does
when mentioned in a release's chat, as you, with your role, and replies in
the Slack thread with what it changed and the release's preview. Later
mentions in the thread keep working on the same release. Publishing stays
in Outboard.

It needs the built-in agent and a host that keeps working after it
answers: `serve` or another long-lived server, or a Worker with the
agent's Workflow.

1. At api.slack.com/apps, **Create New App › From a manifest**, and paste
   this with your site's address:

   ```yaml
   display_information:
     name: Outboard
   features:
     bot_user:
       display_name: Outboard
       always_online: true
   oauth_config:
     scopes:
       bot:
         - app_mentions:read
         - chat:write
         - chat:write.customize
         - users:read
         - users:read.email
         - channels:history
         - groups:history
         - reactions:write
   settings:
     event_subscriptions:
       request_url: https://example.com/outboard/slack/events
       bot_events:
         - app_mention
   ```

2. Install it to the workspace, then set `SLACK_BOT_TOKEN` (the bot token,
   `xoxb-…`) and `SLACK_SIGNING_SECRET` (Basic Information) on the live
   site, and deploy.
3. Invite the app to the channels it should listen in.
4. Make sure the people who will ask are in Outboard's People, with the
   email their Slack account uses.

How it decides:

- **Who's asking:** the person in `users.json` whose email the Slack
  account has. Anyone else gets a polite no. Their role applies as it does
  on the page.
- **Which agent:** the one the words mention (`@designer`), else the one
  already answering in the thread, else the site's default.
- **Which release:** the one you name ("add this to the Spring launch
  release"), else the one the thread is already on, else a new release
  named after the request. A question starts none.

Every request is checked against Slack's signature. Outboard stores
nothing for Slack beyond the two variables.

## Hosting it for a team

On your own machine Outboard works in the checkout, which is for
development and staging (see [above](#what-runs-on-your-machine-is-for-development)).
A live site keeps everything in its GitHub repository through GitHub's
API, with no checkout. In order:

On Cloudflare Workers with an Astro site, one command does these steps:
`npx @nocodesupplyco/outboard deploy cloudflare` (see the
[Cloudflare guide](https://github.com/nocodesupplyco/outboard/blob/main/docs/outboard/deploy-cloudflare.md)).
A coding agent can run it for you: the package carries its instructions in
`skills/deploy/SKILL.md`. On any host, `npx @nocodesupplyco/outboard doctor --url https://your-site.example`
checks the result.

A new site can start from a button instead: the
[repository's README](https://github.com/nocodesupplyco/outboard#put-it-online)
has one for Cloudflare Workers and one for Vercel. A site made that way
needs only step 3's token: it works out its repository and signing key,
and the first person claims it on the sign-in page with the token (while
`users.json` is empty), in place of step 5.

1. Deploy the site where `/outboard` has a server: an Astro adapter,
   Next.js, `serve` in a container, or a Cloudflare Worker (see the
   [Cloudflare guide](https://github.com/nocodesupplyco/outboard/blob/main/docs/outboard/deploy-cloudflare.md)).
2. Set `OUTBOARD_SECRET` to at least 32 random characters, for example
   from `openssl rand -base64 32`. A shorter one is refused at start.
3. Set `OUTBOARD_GITHUB_REPO` (`owner/repo`) and `OUTBOARD_GITHUB_TOKEN`:
   a fine-grained token for that one repository with Contents and Pull
   requests set to read and write. A GitHub App's three variables work
   in its place (see [Environment](#environment)).
4. Set `OUTBOARD_URL` to the live site's address on every deployment, and
   `site.url` in `outboard/outboard.json` to the same.
5. Get the first admin's sign-in link from a terminal (see
   [Signing in](#signing-in)). Everyone after is invited from Settings ›
   People.
6. Optional: `ANTHROPIC_API_KEY` and `npm i @anthropic-ai/sdk` for the
   built-in agent; `RESEND_API_KEY` and `OUTBOARD_MAIL_FROM` to email
   sign-in links.

On the GitHub store:

- A release opens a draft proposed change (pull request). Publish merges
  it.
- General updates, the changes outside any release, draft on the branch
  `outboard/general` and publish like a release.
- Each person's active release is kept in a cookie, so two people can
  work in different releases at once.
- Comments on General updates commit to the default branch. If that
  branch is protected, add the token's account (or Outboard's GitHub App)
  to the rule's bypass list, or those writes are refused, saying so.

### Signing in

No email service is needed. People sign in with a passkey (Face ID, Touch
ID or a device's screen lock), whose public key Outboard keeps beside them
in `users.json`. There are three ways to get in the first time:

- **A link an admin copies.** Settings › People › the person › Copy
  Sign-In Link. It works for 7 days or until they save a passkey, and
  signs in from a button, never on opening, so a chat app's link preview
  can't use it.
- **A link from a terminal,** for the first admin on a deployment:

  ```sh
  OUTBOARD_SECRET=<the deployment's> npx @nocodesupplyco/outboard link you@example.com --url https://your-site.example
  ```

- **An emailed link,** when a mailer is set: `RESEND_API_KEY` and
  `OUTBOARD_MAIL_FROM` add "Email me a sign-in link" through Resend. It
  works for 15 minutes. Any other mail service fits: pass
  `mailer: { name, sendMagicLink({ to, name, link, siteName }) }`.

The sign-in link shows on the page only on localhost, and only while
`outboard.json` names no live site address (`site.url` is unset or local)
and `OUTBOARD_URL` is unset or local. Anywhere else a link asked for
without a mailer is printed in the server's terminal only.

A sign-in link always points at the site's own address (`site.url`, else
`OUTBOARD_URL`), never at the address a request names. Outboard refuses to
make one without it.

Sign out ends that browser's session for good, not just its cookie. Sign
out everywhere (on a person's page) ends every session, copied link and
key issued to them before now.

For OAuth or single sign-on, `identity: (req) => email | null` tells
Outboard who a request is from something the site already trusts:
Cloudflare Access, an oauth2-proxy in front of the site, or the site's own
sign-in. The email must be in `users.json`, whose role still decides what
they may do. Trust only headers your proxy sets and strips from browsers.

```ts
createOutboard({ identity: (req) => req.headers.get("x-auth-request-email") });
```

With `sso: true` beside it, the sign-in page offers **Continue with single
sign-on** (`sso: "Google"` reads **Continue with Google**), which opens `/outboard/sso`: the one address the proxy has to
stand in front of. There the person `identity` names gets a session of
Outboard's own, which then works where the proxy isn't: the site's pages,
a release's preview.

#### Single sign-on with Cloudflare Access

On a Cloudflare Worker this needs no code. Create a self-hosted Access
application for the path `outboard/sso` on the live hostname (with Google,
say, as its sign-in method), then set two variables:

```jsonc
"vars": {
  "OUTBOARD_ACCESS_TEAM_DOMAIN": "acme.cloudflareaccess.com",
  "OUTBOARD_ACCESS_AUD": "<the application's AUD tag>",
  "OUTBOARD_ACCESS_LABEL": "Google" // optional: "Continue with Google"
}
```

Outboard verifies the token Access signs (`Cf-Access-Jwt-Assertion`: its
signature against the team's keys, its audience, issuer and dates) and
never believes the plain email header, which anyone can send to a
`workers.dev` or preview address. The person must still be in
`users.json`; passkeys and sign-in links keep working beside it. The steps
in full, and why Access goes in front of that one path only, are in
[Deploying on Cloudflare Workers](../../docs/outboard/deploy-cloudflare.md#single-sign-on-with-cloudflare-access).
Elsewhere, `cloudflareAccess({ teamDomain, aud })` from
`@nocodesupplyco/outboard/cloudflare` is the same check as an `identity`.

### A release's preview

The live site's address always shows the live site. A release shows on the
preview your host builds of its branch. A page keeps its path; only the
address changes. For a release named "Spring pricing":

| Host | Address |
| --- | --- |
| Cloudflare Workers | `https://outboard-spring-pricing-<worker>.<account>.workers.dev/pricing`, or on your own domain: `https://outboard-spring-pricing.example.com/pricing` |
| Vercel | `https://<project>-git-outboard-spring-pricing-<team>.vercel.app/pricing` |
| Netlify | `https://outboard-spring-pricing--<site>.netlify.app/pricing` |
| Your own domain | `https://outboard-spring-pricing.preview.example.com/pricing` |

Outboard finds each preview from what the host reports to GitHub, or from
`OUTBOARD_PREVIEW_URL`. Give each deployment its own branch: Outboard
reads the host's variable (see `OUTBOARD_DEPLOY_BRANCH` below).

Vercel and Netlify can put previews on your own domain themselves. On
Cloudflare Workers, a wildcard DNS record, a small router Worker and
`OUTBOARD_RELEASE_URL` do it: the site's Worker passes a release's address
on to its build. The steps are in
[Deploying on Cloudflare Workers](../../docs/outboard/deploy-cloudflare.md#releases-on-your-own-domain).

With `OUTBOARD_URL` set, a preview runs no Outboard of its own. It answers
only `loader.js` and `GET /outboard/api/build` and forwards every other
`/outboard` request to the live site, so only the live deployment needs
the secrets, and updating Outboard is one deploy. A static host with no
server adds one rewrite rule instead:
`/outboard/* https://<live site>/outboard/:splat 200` (Netlify's
`_redirects`, Vercel's `rewrites`).

A preview is locked to the team. Its pages ask the live Outboard who is
signed in before they are served. Someone not signed in is sent to sign in
on the live site and comes straight back to the same page. The built-in
agent and QA get through with a short-lived pass of Outboard's own. The
lock runs wherever the preview's pages pass through code:

- on a Cloudflare Worker (`withOutboard`);
- under `serve`;
- in a Next.js app's `proxy.ts` (above);
- for an Astro site whose preview pages render on request
  (`outboard({ drafts: "on-request" })`).

A page prerendered into a static host's files is served before any code,
so use on-request drafts for previews there, or the host's own protection.

### Who's here, on serverless hosts

Presence (the faces, and the outline on a field someone is typing in) is
held in the server's memory. Nothing of it is stored.

- **One server** (`serve`, an Astro or Next.js Node server, one
  container): works as is.
- **Serverless** (Cloudflare Workers, Vercel or Netlify functions,
  several containers behind a load balancer): each instance holds its
  own, so two people on different instances may not see each other.
  Comments, saves and their merging work the same either way. Outboard
  does not ship a shared presence store yet.

## Configuration reference

### Files in the repository

```
outboard/outboard.json              site, agents, roles, tags, theme, tasks, collections (optional; defaults apply)
outboard/users.json                 who can sign in
outboard/threads/<scope>/<n>.json   one thread per file; scope = release slug or "main"
outboard/threads/<scope>/<n>.webp   its screenshot (or .png)
outboard/releases/<slug>.json       a release, on its own branch outboard/<slug>
outboard/mods/                      the site's own additions to the overlay (optional)
outboard/content/                   structured content, when the site keeps it (optional)
```

```json
{
  "$schema": "outboard-users/v0.1",
  "users": [{ "email": "you@example.com", "name": "Your Name", "handle": "you", "role": "admin" }]
}
```

Every format, route and tool is specified in
[`docs/outboard/contracts.md`](https://github.com/nocodesupplyco/outboard/blob/main/docs/outboard/contracts.md).

### outboard.json

```json
{
  "$schema": "outboard/v0.1",
  "site": { "name": "Your site", "url": "https://your-site.example" },
  "agents": [{ "id": "claude", "name": "Claude", "context": "…" }],
  "roles": {
    "admin":     { "label": "Admin" },
    "marketing": { "label": "Marketing", "edit": true, "agent": "anything", "publish": true },
    "commenter": { "label": "Commenter" }
  },
  "tags": ["copy", "design", "bug"],
  "theme": { "name": "harbor" }
}
```

| Key | Holds |
| --- | --- |
| `site` | `name`, `url` (the live address: sign-in links point here) and an optional `logo` for the sign-in page |
| `agents` | The agents people can mention (see [Agents and MCP](#agents-and-mcp)) |
| `roles` | A role's `label` and what it allows: `edit` (change content, start releases), `agent` (`"none"`, `"content"` or `"anything"`: what a mention of an agent may change), `publish`, `manage` (settings, keys). A permission left out takes the default role of the same name's, else a commenter's |
| `tags` | The tags a comment can carry |
| `theme` | The theme and the base values (see [Customizing](#customizing)) |
| `tasks` | Saved work for agents (see [Tasks](#tasks)) |
| `prompts` | The site's own words for QA, auto-tagging and suggested rewrites, edited in Settings |
| `ui` | How the dock's tabs and the Content panel are arranged |
| `siteSettings` | What the site's own Settings pages saved. Committed, so never a key |

Most of it is edited in Settings. The file is optional: defaults apply.

### Environment

| Variable | Does |
|---|---|
| `OUTBOARD_SECRET` | Signs sign-in links, sessions, passkey challenges and tokens. At least 32 characters (`openssl rand -base64 32`); a shorter one is refused at start. Unset on your own machine, a random one is generated once into `<repo>/.outboard/secret`, and `.outboard/` is added to `.gitignore`. Unset on a deployment that keeps everything in GitHub, Outboard signs with a key made from the GitHub token (or the app's private key), so a new token signs everyone out; set it to avoid that. |
| `OUTBOARD_GITHUB_REPO` | `owner/repo`. Turns on the GitHub store: a deployment with no checkout keeps everything in that repository. Unset where a GitHub token or app is set, it is the repository the host built from: Vercel's `VERCEL_GIT_REPO_OWNER` and `VERCEL_GIT_REPO_SLUG`, or on Cloudflare's Workers Builds the build's own `origin` (an Astro site). |
| `OUTBOARD_GITHUB_TOKEN` | The token for it. Or a GitHub App: `OUTBOARD_GITHUB_APP_ID`, `OUTBOARD_GITHUB_APP_PRIVATE_KEY` and `OUTBOARD_GITHUB_APP_INSTALLATION_ID`. |
| `OUTBOARD_GITHUB_API_URL` | GitHub Enterprise Server's API address. |
| `OUTBOARD_DEFAULT_BRANCH` | The branch the live site is built from (default: the repository's). |
| `OUTBOARD_DEPLOY_BRANCH` | The branch this deployment was built from. Default: the host's `WORKERS_CI_BRANCH`, `VERCEL_GIT_COMMIT_REF` or `CF_PAGES_BRANCH`. |
| `OUTBOARD_DEPLOY_COMMIT` | The commit this deployment serves, answered at `GET /outboard/api/build`. Default: the host's `WORKERS_CI_COMMIT_SHA`, `VERCEL_GIT_COMMIT_SHA` or `CF_PAGES_COMMIT_SHA`. |
| `OUTBOARD_URL` | The live Outboard every deployment of the site uses: the live site's address, set on every deployment. A deployment at another address (a release's preview) forwards `/outboard` there. Unset on Vercel, it is the project's production address (`VERCEL_PROJECT_PRODUCTION_URL`); unset anywhere else, every deployment is its own Outboard. |
| `OUTBOARD_PREVIEW_URL` | For a host that names a branch's build by address and does not report it to GitHub as a deployment (Cloudflare's Workers Builds): `https://{branch}-<worker>.<subdomain>.workers.dev`. It must be https with `{branch}` in the host; `{branch}` stands for the branch as a DNS label (`previewAlias(branch)` from `@nocodesupplyco/outboard/server`). |
| `OUTBOARD_RELEASE_URL` | Cloudflare Workers only, with `OUTBOARD_PREVIEW_URL`: where people open a release on the site's own domain, `https://{branch}.example.com`. Needs a proxied wildcard DNS record and the router Worker (`@nocodesupplyco/outboard/cloudflare/router`) on the route `*.example.com/*`, never the site's own Worker. |
| `OUTBOARD_CLOUDFLARE_TOKEN` | Optional, Cloudflare Workers with `OUTBOARD_PREVIEW_URL`: a secret holding a Cloudflare API token that can read Workers Builds (Account › Workers Builds Configuration › Read; a user token from My Profile › API Tokens, since the Builds API refuses account-owned ones). With it, when a draft's build fails the built-in agent is shown the build's error lines and can fix what they name. Without it nothing changes. It is sent only to Cloudflare's API; no route returns it. |
| `OUTBOARD_ROOT` | Outboard's folder, relative to the working directory (default `<repo>/outboard`). |
| `OUTBOARD_CORPUS_ROOT` | The structured content folder (default `<repo>/outboard/content` when it holds a `corpus.config.json`). On the GitHub store, its path in the repository. |
| `RESEND_API_KEY` + `OUTBOARD_MAIL_FROM` | Optional: email sign-in links through Resend. |
| `OUTBOARD_ACCESS_TEAM_DOMAIN` + `OUTBOARD_ACCESS_AUD` | Optional, on a Cloudflare Worker: single sign-on through Cloudflare Access (see [Signing in](#single-sign-on-with-cloudflare-access)). `OUTBOARD_ACCESS_LABEL` names the provider on its button (`Google`). |
| `ANTHROPIC_API_KEY` | Optional: the built-in agent, auto-tagging, QA's proofreading and suggested rewrites. Needs `@anthropic-ai/sdk` installed. |
| `OUTBOARD_WRITER` | The model those use (default `claude-sonnet-5-5`). An agent's `"model"` overrides it for that agent. |
| `SLACK_BOT_TOKEN` + `SLACK_SIGNING_SECRET` | Optional: the site's Slack app (see [From Slack](#from-slack)). |
| `PLAYWRIGHT_CHROMIUM` | A Chromium for agent screenshots. Otherwise the newest under `PLAYWRIGHT_BROWSERS_PATH` or `/opt/pw-browsers`, else Playwright's own. Screenshots need `playwright-core` installed beside this package. |

### Commands

Run each as `npx @nocodesupplyco/outboard <command>`. `--root <dir>` on any
of them names Outboard's folder (default `<repo>/outboard`). `--help`
prints the usage and `--version` the version.

| Command | Does |
| --- | --- |
| `init --email <you@example.com> [--name <name>] [--site <name>] [--dir <path>] [--url <origin>] [--no-commit]` | Sets Outboard up in this repository: `outboard.json` and `users.json` (you, as admin), the local secret kept out of git, one commit. Without `--url`, `site.url` is the dev address of the framework the site is on (Astro, Next.js), else `serve`'s. It never overwrites: where a template already ships `outboard.json` and nobody is in `users.json`, it adds you and keeps the settings. |
| `serve [--dir <path>] [--port 4400] [--host 127.0.0.1] [--base /outboard] [--site-url <origin>]` | Serves Outboard's routes and a folder of static files, adding the loader's script tag to every HTML page that lacks it. `--host 0.0.0.0` reaches it from a phone on the same network. |
| `serve --proxy <url>` | The same in front of a server you already run. |
| `deploy cloudflare [--name <worker>] [--branch <live branch>] [--screenshots] [--dry-run]` | Puts an Astro site and Outboard on a Cloudflare Worker, with wrangler signed in: writes the Worker's files, makes `OUTBOARD_SECRET` and sets it on the Worker without showing it, deploys, and prints your sign-in link. Asks for the GitHub token at a terminal (typed hidden), or reads `OUTBOARD_GITHUB_TOKEN`. Safe to run again. |
| `deploy cloudflare --builds [--account <id>]` | After a push: connects the Worker to its repository through Cloudflare's API, so each push builds the site and each release gets a preview. Says the dashboard's settings when it can't. |
| `link <email> [--url <origin>]` | Prints a sign-in link for someone in `users.json`, good for 7 days. Signed with `OUTBOARD_SECRET`, else this checkout's secret. |
| `token --agent <id> [--scope <release\|main\|*>] [--url <origin>]` | Prints an agent's key for the MCP queue and the command to connect. |
| `eject <content\|inbox\|settings\|thread> [--force]` | Copies one of Outboard's panels into `outboard/mods/ejected/<piece>/` for you to change. |
| `doctor [--merge] [--url <origin>]` | What needs attention, each with its fix. Hosting: the Worker's settings in this folder, what the live site answers (`--url` checks a site on any host), and releases on your own domain when `OUTBOARD_RELEASE_URL` is set. Builds: on Netlify or Vercel, whether a comment (a commit of Outboard's own files) is kept from rebuilding the site. Ejected pieces: what changed in Outboard's copy since; `--merge` folds those changes into yours. Exits 1 while anything does. Last, how the content is written (`docs/content-formatting.md`), which is said and never changes the exit code. |

### Bindings in detail

| Import | What it is |
|---|---|
| `@nocodesupplyco/outboard/server` | The framework-free core. `createOutboard(options).handle(request)` takes a Web `Request` and returns a `Response` for every route under `/outboard`, or `null` for anything else so the host falls through to its own pages. |
| `@nocodesupplyco/outboard/astro` | The Astro integration: one on-demand route at `/outboard/[...path]` and the loader on every page. |
| `@nocodesupplyco/outboard/next` | Route handlers (`outboard`) and `withOutboard(nextConfig)`. Also `whoIs`, `signInPath` and `siteSetting` for the site's own pages. |
| `@nocodesupplyco/outboard/cloudflare/router` | The router Worker for releases on the site's own domain: its default export, on a wildcard route, with the site's Worker bound as `OUTBOARD_SITE`. |
| `@nocodesupplyco/outboard/next/gate` | `proxy`, the lock on a release's preview, for `proxy.ts`; `outboardGate()` to call from a proxy of your own. |
| `@nocodesupplyco/outboard/node` | `serve({ port, dir \| proxy, ...options })` on `node:http`. The command wraps it. |
| `@nocodesupplyco/outboard/cloudflare` | `withOutboard` for a Worker entry. With `@nocodesupplyco/outboard/astro/instance` (the site's own Outboard) and `@nocodesupplyco/outboard/cloudflare/agent` (the `OutboardAgent` Workflow class). |
| `@nocodesupplyco/outboard/mods` | What a site's own code in `outboard/mods/` builds on. |

**Astro.** The route is rendered on demand, which `astro dev` does with no
adapter. A production build needs one (for example `@astrojs/node`); a
static build with no adapter ships without Outboard. Options that are
plain data (`root`, `basePath`, `siteUrl`, `repoRoot`, `defaultBranch`,
`corpus`) reach the built server. A custom `store`, `mailer`, `tagger` or
`capturer` applies in dev. `corpus` names the structured content folder.
With one, search covers it and content can be edited in the Content panel.
Without one, Outboard lists pages and takes comments. In `astro dev` every element carries
its file and line, so a pin, the agent and Edit mode know where its words
live.

**Next.js.** Next.js 16 or later, with the app router. `withOutboard` adds
a dev-only loader (Turbopack or webpack) that marks every element of the
site's own `.jsx` and `.tsx` with its file and line, and keeps Outboard
out of the server bundle. `proxy.ts` locks a release's preview to the
team; on the live site and in `next dev` it lets everything through.

**Plain HTML and `serve`.** `serve` adds the loader's tag to every HTML
page that lacks it (or add `<script src="/outboard/loader.js" defer></script>`
before `</body>` yourself). For a signed-in browser it marks each element
with its file and line. Edit mode changes a page's words in its own HTML
file, one commit per change.

**Anything else.** Call `createOutboard()` once and hand it each request
under `/outboard`; or put `serve --proxy` in front.

## Customizing

Outboard is MIT licensed and meant to be changed. In order of effort:
settings, a theme, mods, ejecting a panel, forking.

### Themes

Outboard ships six themes: Harbor (the default), Rail, Dial, Banner,
Ledger and Capsule. A theme moves the dock, changes how its layers are
told apart, and brings its own openly licensed icons and fonts. Each
person picks theirs in Settings › Appearance › Theme. The site's own, for
anyone who hasn't picked, is `"theme": { "name": "rail" }` in
`outboard.json`. A site can add its own themes:
[THEMES.md](./THEMES.md).

Under any theme, Outboard's look comes from ten base values. Every other
colour, size, corner and gap is computed from them, in the overlay and on
the sign-in page:

```json
{
  "theme": {
    "name": "harbor",
    "color": { "hue": 250, "saturation": 0.8, "light": "#f4f5f7", "dark": "#16181d", "scheme": "auto" },
    "font": { "primary": "Inter, system-ui, sans-serif", "accent": "ui-monospace, monospace", "size": "13px" },
    "radius": { "base": "6px" },
    "space": { "unit": "3px" }
  }
}
```

| Value | Default | What it drives |
| --- | --- | --- |
| `name` | `harbor` | The theme: one of Outboard's six, or a mod's. |
| `color.hue` | `162` | The accent wheel: the live site is this hue, and the ten release colours sit at fixed turns from it. |
| `color.saturation` | `1` | A multiplier on the wheel's colour: `0` is greyscale, `2` louder. |
| `color.light` | `#f0eee6` | The light end of the neutrals: the surface in light mode, the text in dark. |
| `color.dark` | `#1d1c1a` | The dark end: the text in light mode, the surface in dark. Every grey, rule, hover and shadow is a mix of the two. |
| `color.scheme` | `auto` | `light` or `dark` fixes it; `auto` follows the system. |
| `font.primary` | Geist | Every word. |
| `font.accent` | Geist Mono | Data details: times, counts, tags, paths. |
| `font.size` | `12px` | The body; the other sizes and every line height follow. |
| `radius.base` | `4px` | A control's corner; cards, popovers and the dock nest outward from it. |
| `space.unit` | `3px` | The gaps between things. |

Leave out what you don't change. A theme sets its own values first and
these win over them.

Each value is also a CSS custom property, for a site that keeps its tokens
in CSS. Set on the `outboard-app` element, it wins over `outboard.json`.
The sign-in page is served by Outboard, so only `outboard.json` reaches it.

```css
outboard-app {
  --outboard-color-hue: 250;
  --outboard-radius-base: 6px;
}
```

The other names follow the same pattern: `--outboard-color-saturation`,
`--outboard-color-light`, `--outboard-color-dark`, `--outboard-color-scheme`,
`--outboard-font-primary`, `--outboard-font-accent`, `--outboard-font-size`,
`--outboard-space-unit`. These ten are the public theming API. Every other
token inside the shadow root is private and may change. The state colours
(ok, warn, danger) and the person colours keep their hues, because they
carry meaning.

### Mods

A mod is the site's own code for the overlay, in `outboard/mods/` in the
site's repository:

```tsx
// outboard/mods/index.tsx
import { defineOutboard, Item, useSession } from "@nocodesupplyco/outboard/mods";

function Checklist() {
  const session = useSession();
  return <Item title="Proofread the pricing page" detail={session?.release.name} />;
}

export default defineOutboard({
  tabs: [{ id: "checklist", label: "Launch checklist", Panel: Checklist }],
});
```

`defineOutboard` takes `tabs` (a tab in the dock and its panel),
`settings` (a page in Settings; what it saves goes to `siteSettings` in
`outboard.json`), `commands` (in ⌘K), `blocks` (a block type for the
content editor, rendered by one of the site's own components) and `themes`.
Outboard builds the folder with esbuild, so install it in the site
(`npm i -D esbuild`). A mod is handed no tokens, keys or request function:
every change still goes through Outboard's own actions, which the server
checks against the person's role. An agent's run cannot write
`outboard/mods/`.

`@nocodesupplyco/outboard/mods` is the stable API. A working example is
[`outboard/mods/index.tsx`](https://github.com/nocodesupplyco/outboard/blob/main/outboard/mods/index.tsx)
in the repository.

### Ejecting a panel

`npx @nocodesupplyco/outboard eject content` (or `inbox`, `settings`,
`thread`) copies one of Outboard's own panels into
`outboard/mods/ejected/<piece>/`, and Outboard draws your copy in place of
its own. An ejected panel imports Outboard's internals, which change
between versions: after updating Outboard, run
`npx @nocodesupplyco/outboard doctor`.

## Security

- Roles are enforced on the server, never only in the overlay.
- The API never returns a stored secret, a provider's key or another
  person's token.
- A signed-out browser loads none of the overlay, and nothing Outboard
  answers is indexed (`X-Robots-Tag: noindex`).
- Set `OUTBOARD_SECRET` on every deployment, and treat copied sign-in
  links and keys like passwords.

To report a vulnerability, see
[SECURITY.md](https://github.com/nocodesupplyco/outboard/blob/main/SECURITY.md).
Please do not open a public issue for one.

## Links

- [The repository](https://github.com/nocodesupplyco/outboard), with the
  starters in [`examples/`](https://github.com/nocodesupplyco/outboard/tree/main/examples)
- [Deploying on Cloudflare Workers](https://github.com/nocodesupplyco/outboard/blob/main/docs/outboard/deploy-cloudflare.md)
- [Themes](./THEMES.md)
- [Contracts](https://github.com/nocodesupplyco/outboard/blob/main/docs/outboard/contracts.md):
  the files, HTTP API and MCP tools
- [How far one repository goes](https://github.com/nocodesupplyco/outboard/blob/main/docs/SCALING.md)
- [Contributing](https://github.com/nocodesupplyco/outboard/blob/main/CONTRIBUTING.md)
  and [the overlay, for contributors](https://github.com/nocodesupplyco/outboard/blob/main/docs/outboard/overlay.md)
- [Changelog](https://github.com/nocodesupplyco/outboard/blob/main/CHANGELOG.md)
- [Security](https://github.com/nocodesupplyco/outboard/blob/main/SECURITY.md)

MIT, © No-Code Supply Co.
