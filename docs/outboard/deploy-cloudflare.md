# Deploying on Cloudflare Workers

One Worker serves your site and Outboard. Your repository on GitHub is the
store, and each release gets a preview at its own address. This guide is
for an Astro site built with `@astrojs/cloudflare`, the setup Outboard is
tested on. The Worker entry takes any handler with a `fetch`, so another
framework's Worker follows the same steps with its own build.

**The short way.** In the site's folder, with Outboard set up
(`npm create outboard`) and the repository on GitHub:

```sh
npx wrangler login                                      # once: opens your browser
npx @nocodesupplyco/outboard deploy cloudflare          # steps 1 to 6 below
git add -A && git commit -m "Host on Cloudflare" && git push
npx @nocodesupplyco/outboard deploy cloudflare --builds # step 7
npx @nocodesupplyco/outboard doctor                     # checks all of it
```

Or ask your coding agent to "put this site online": the package carries
its instructions (`node_modules/@nocodesupplyco/outboard/skills/deploy/SKILL.md`).
The rest of this guide is what those commands do, for doing it by hand or
changing it after.

This guide is for `@astrojs/cloudflare` 14. From 15 the adapter reads
`cloudflare.config.ts` in place of `wrangler.jsonc`, which Outboard isn't
tested on yet.

Placeholders used below: `my-site` (the Worker's name), `my-subdomain`
(your account's `workers.dev` subdomain), `my-org/my-site` (the GitHub
repository) and `main` (the branch the live site is built from).

## What you need

- **The Workers Paid plan.** On the free plan a Worker gets 10 ms of CPU
  time and 50 outbound requests per request, and Outboard needs more of
  both.
- **Static assets**, with the Worker run first for `/outboard`.
- **Workflows**, for the built-in agent: each run is a Workflow instance.
  Leave it out if agents only connect over MCP.
- **A browser binding** (Cloudflare's Browser Rendering, also called
  Browser Run), for the agent's screenshots. Optional.
- **A cron trigger**, for scheduled tasks. Optional.
- **Workers Builds**, to build the live site and a preview for each branch
  from GitHub.
- A GitHub token for the repository (step 3).

## 1. The site

Install the adapter, wrangler and, for screenshots, the browser driver:

```sh
npm i @nocodesupplyco/outboard @astrojs/cloudflare@14
npm i -D wrangler
npm i @cloudflare/puppeteer     # only for the agent's screenshots
npm i @anthropic-ai/sdk         # only for the built-in agent
```

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import cloudflare from "@astrojs/cloudflare";
import outboard from "@nocodesupplyco/outboard/astro";

export default defineConfig({
  output: "static",
  // Pages are prerendered in Node; Outboard keeps its own session in a cookie.
  adapter: cloudflare({ prerenderEnvironment: "node", imageService: "passthrough" }),
  session: false,
  integrations: [
    // The branch the live site is built from. A build of any other branch
    // is a release's preview, with its pages rendered on request.
    outboard({ defaultBranch: "main", drafts: "on-request" }),
  ],
});
```

`drafts: "on-request"` matters twice. A preview's pages pass through the
Worker, so the lock that keeps a preview to your team can run. And on a
site with structured content in `outboard/content/`, a change of words in a
release shows on the next load, read from the release's branch through
GitHub, without waiting for a build. The live site stays static.

`defaultBranch` here must name the same branch as `OUTBOARD_DEFAULT_BRANCH`
in `wrangler.jsonc`: the build reads the first and the running Worker the
second.

## 2. The Worker entry

```ts
// src/worker.ts — wrangler.jsonc's "main"
import puppeteer from "@cloudflare/puppeteer";
import { handle } from "@astrojs/cloudflare/handler";
import { outboard } from "@nocodesupplyco/outboard/astro/instance";
import { withOutboard } from "@nocodesupplyco/outboard/cloudflare";

export default withOutboard({ fetch: handle }, outboard, { browser: puppeteer });
export { OutboardAgent } from "@nocodesupplyco/outboard/cloudflare/agent";
```

- `withOutboard(handler, outboard, options)` answers `/outboard/*` (and
  the OAuth discovery paths under `/.well-known/`) itself, applies a
  preview's lock, and passes everything else to your site's handler. It
  also adds the `scheduled` handler the cron trigger wakes.
- `OutboardAgent` is the Workflow class. It must be exported from the same
  module as the default export.
- Without screenshots, leave out the `puppeteer` import and the third
  argument.

## 3. wrangler.jsonc

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "my-site",
  "main": "./src/worker.ts",
  "compatibility_date": "2026-10-01",
  // nodejs_compat: Node APIs, and vars and secrets on process.env, which
  // is where Outboard reads them.
  // global_fetch_strictly_public: fetch() goes through the front door, so
  // Outboard can read a release's preview, another workers.dev address on
  // the same account.
  "compatibility_flags": ["nodejs_compat", "global_fetch_strictly_public"],
  "workers_dev": true,
  "preview_urls": true,

  // Outboard's own requests reach the Worker even where a file of the
  // same name was built. Only the loader stays a static file.
  "assets": { "binding": "ASSETS", "run_worker_first": ["/outboard/*", "!/outboard/loader.js"] },

  // An agent's turn can take a while. Paid plan; 300000 is the most.
  "limits": { "cpu_ms": 300000 },
  "observability": { "enabled": true },

  // The built-in agent's runs. A deploy creates the Workflow.
  "workflows": [{ "name": "my-site-agent", "binding": "OUTBOARD_AGENT_WORKFLOW", "class_name": "OutboardAgent" }],

  // A browser for the agent's screenshots. Optional.
  "browser": { "binding": "OUTBOARD_BROWSER" },

  // Scheduled tasks. The cron only wakes Outboard, which reads the
  // schedules from outboard.json. Optional.
  "triggers": { "crons": ["*/15 * * * *"] },

  // Plain values. Secrets are set with `wrangler secret put` (step 5).
  "vars": {
    "OUTBOARD_GITHUB_REPO": "my-org/my-site",
    "OUTBOARD_DEFAULT_BRANCH": "main",
    "OUTBOARD_URL": "https://my-site.my-subdomain.workers.dev",
    "OUTBOARD_PREVIEW_URL": "https://{branch}-my-site.my-subdomain.workers.dev"
    // "OUTBOARD_MAIL_FROM": "Your Site <hello@your-domain.example>"
  }
}
```

What each part is for:

| Setting | Why |
| --- | --- |
| `assets.binding: "ASSETS"` | A Worker can't fetch its own address, so Outboard reads the site's own pages (for search, QA and the agent) from the assets binding. The name must be `ASSETS`. |
| `assets.run_worker_first` | A release's preview forwards `/outboard` requests to the live site. Without this, a static file of the same name would be served before the Worker saw the request. |
| `workflows[].binding` | Must be `OUTBOARD_AGENT_WORKFLOW`, with `class_name` `OutboardAgent`. The Workflow's `name` is yours to choose. |
| `browser.binding` | Must be `OUTBOARD_BROWSER`. |
| `triggers.crons` | Any interval. A scheduled task runs at the first wake after it is due. |
| `OUTBOARD_URL` | The live site's address. A deployment at any other address is a preview and forwards `/outboard` there. |
| `OUTBOARD_PREVIEW_URL` | Where a branch's preview answers. `{branch}` stands for the branch's name as a DNS label: `outboard/spring-pricing` becomes `outboard-spring-pricing`. |

The assets directory is not named here: the Astro adapter fills it in at
build. Another framework's Worker names `assets.directory` itself.

Set `site.url` in `outboard/outboard.json` to the same address as
`OUTBOARD_URL`, and commit it. Sign-in links point there.

On a custom domain, use that address for `OUTBOARD_URL` and `site.url`.
Previews stay on `workers.dev` unless you give releases an address on your
own domain ([below](#releases-on-your-own-domain)).

## 4. The first deploy, from a terminal

Deploy once by hand, so the Worker exists and has its secrets before
Workers Builds runs.

```sh
npx astro build
npx wrangler deploy
```

A build bakes in its branch. Workers Builds names it (`WORKERS_CI_BRANCH`).
From a terminal on another branch, set `OUTBOARD_DEPLOY_BRANCH=main` for the
build.

## 5. Secrets

```sh
openssl rand -base64 32 | npx wrangler secret put OUTBOARD_SECRET
npx wrangler secret put OUTBOARD_GITHUB_TOKEN
npx wrangler secret put ANTHROPIC_API_KEY      # optional: the built-in agent
npx wrangler secret put RESEND_API_KEY         # optional: emailed sign-in links
npx wrangler secret put SLACK_BOT_TOKEN        # optional: the Slack app
npx wrangler secret put SLACK_SIGNING_SECRET
```

| Secret | Value |
| --- | --- |
| `OUTBOARD_SECRET` | At least 32 random characters. Outboard refuses a shorter one. Keep a copy: step 6 needs it. |
| `OUTBOARD_GITHUB_TOKEN` | A fine-grained GitHub token for the one repository, with **Contents** and **Pull requests** set to read and write. (Metadata: read is added by GitHub.) A GitHub App works in its place: `OUTBOARD_GITHUB_APP_ID`, `OUTBOARD_GITHUB_APP_PRIVATE_KEY` and `OUTBOARD_GITHUB_APP_INSTALLATION_ID`. |
| `ANTHROPIC_API_KEY` | The built-in agent, auto-tagging and QA's proofreading. Needs `@anthropic-ai/sdk` in the site's dependencies. |
| `RESEND_API_KEY` | With `OUTBOARD_MAIL_FROM` in `vars`, adds "Email me a sign-in link". |

Keep the plain variables in `wrangler.jsonc`, not the dashboard: a deploy
sets them from the file and removes dashboard-only ones.

Commits go through the token's account, and Outboard names each person in
them. A fine-grained token has no Checks permission and doesn't need one: a
preview says itself which commit it serves, at `GET /outboard/api/build`. A
publish's progress is then timed against the last publish, not read from
the build.

### Optional: let the agent read a failed build

When a change the built-in agent makes breaks the build, GitHub tells
Outboard only that the build failed. Cloudflare keeps the output. Give
Outboard a token that can read it and the agent is shown the error lines
the next time it looks at the page, so it can fix what they name:

1. In Cloudflare, open **My Profile › API Tokens › Create Token › Custom
   token**. It must be a user token: the Builds API refuses account-owned
   ones.
2. Permission: **Account › Workers Builds Configuration › Read**. Account
   resources: the account that owns the Worker. Nothing else.
3. `npx wrangler secret put OUTBOARD_CLOUDFLARE_TOKEN` and paste it.

Without the secret nothing changes. Outboard sends the token only to
`api.cloudflare.com`, for the build a failed Workers Builds check links
to, and no route returns it.

## 6. The first admin

Add yourself to `outboard/users.json` if `init` has not already:

```sh
npx @nocodesupplyco/outboard init --email you@example.com --url https://my-site.my-subdomain.workers.dev
```

Push that, then make your sign-in link, signed with the Worker's secret:

```sh
OUTBOARD_SECRET=<the Worker's secret> npx @nocodesupplyco/outboard link you@example.com --url https://my-site.my-subdomain.workers.dev
```

Open it, sign in, and save a passkey. Everyone after is invited from
Settings › People.

## 7. Workers Builds: the live site and a preview for each branch

In the Cloudflare dashboard: Workers & Pages › `my-site` › Settings ›
Builds › Connect, and pick the repository. Connect the Worker you already
deployed; importing the repository as a new project makes a second Worker.

| Setting | Value |
| --- | --- |
| Git branch (production) | `main` |
| Root directory | the site's folder, if it is not the repository's root |
| Build command | `npm ci && npx astro build` (or your package manager's) |
| Deploy command | `npx wrangler deploy` |
| Enable Preview Builds | on |
| Preview command | `node scripts/upload-preview.mjs` (below) |
| Build watch paths | exclude `outboard/*`, so a comment doesn't rebuild the site |

The Preview command uploads the branch's build as a version of the same
Worker, under an alias Outboard can work out from the branch's name:

```js
// scripts/upload-preview.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { previewAlias } from "@nocodesupplyco/outboard/server";

const branch = process.env.WORKERS_CI_BRANCH;
if (!branch) throw new Error("WORKERS_CI_BRANCH is not set: run this from Workers Builds, or set it to the branch.");
const name = /"name"\s*:\s*"([^"]+)"/.exec(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"))?.[1];
if (!name) throw new Error("wrangler.jsonc has no name.");
// A DNS label is 63 characters: the alias, a dash, the Worker's name.
const alias = await previewAlias(branch, 63 - name.length - 1);
execFileSync("npx", ["wrangler", "versions", "upload", "--preview-alias", alias], { stdio: "inherit" });
```

The preview then answers at `https://<alias>-my-site.my-subdomain.workers.dev`,
which is what `OUTBOARD_PREVIEW_URL` describes. Because it is a version of
the live Worker, it has the same secrets, variables and bindings, and
nothing is set up per release.

Push to `main` and watch the build under the Worker's Deployments. Then
start a release in Outboard: its branch builds, and the release menu's
Open Preview takes you there, signed in.

> **Check this against Cloudflare's current docs.** Outboard's previews
> were built and tested on aliased version addresses
> (`wrangler versions upload --preview-alias`). Cloudflare has since added
> Worker Previews (`wrangler preview`), which give each preview variables
> and secrets of its own and are the default Preview command for a newly
> connected Worker. Its docs now say a custom Preview command must call
> `npx wrangler preview`, and that an older Worker keeps the earlier model
> until a one-time switch. We have not verified that a newly connected
> Worker still accepts the command above, nor tested Outboard on Worker
> Previews. If you use them: a preview needs `OUTBOARD_URL`,
> `OUTBOARD_GITHUB_REPO`, `OUTBOARD_DEFAULT_BRANCH` and the secrets among
> its own settings, and its address must match `OUTBOARD_PREVIEW_URL`
> (Cloudflare documents `<preview-name>-<worker-name>.<subdomain>.workers.dev`;
> how the preview's name is made from a branch like `outboard/spring-pricing`
> is not something we have checked).

## Releases on your own domain

`npx @nocodesupplyco/outboard doctor` checks this setup once
`OUTBOARD_RELEASE_URL` is in `wrangler.jsonc`: the address, and that a
name under the domain answers.

Cloudflare gives a branch's build an address on `workers.dev`. To open a
release at `https://outboard-spring-pricing.example.com` instead, a second,
very small Worker takes requests at those addresses and hands them to
your site's Worker, which passes them on to the release's build. It takes
one DNS record, two short files and one variable.

It needs the site's domain on Cloudflare (a full setup, where Cloudflare
is the domain's DNS) and the steps above already working on `workers.dev`.

> **Don't add the wildcard route to the site's own Worker.** A Worker's
> static files answer before its code, so the live site's pages would be
> served, unlocked, at every subdomain the route catches: a release's
> address and your other subdomains alike. The router below has no files
> of its own, and the live site never runs through it.
> `npx @nocodesupplyco/outboard doctor` checks for this.

**1. A wildcard DNS record.** In the domain's DNS settings add:

| Type | Name | Content | Proxy status |
| --- | --- | --- | --- |
| `AAAA` | `*` | `100::` | Proxied |

`100::` is a placeholder: the router answers, so there is nothing behind
it. A wildcard only applies to names with no record of their own, so your
existing subdomains keep theirs.

**2. The router Worker**, two files beside the site's:

```ts
// src/release-router.ts
export { default } from "@nocodesupplyco/outboard/cloudflare/router";
```

```jsonc
// wrangler.releases.jsonc
{
  "name": "my-site-releases",
  "main": "./src/release-router.ts",
  "compatibility_date": "2026-10-01",
  "workers_dev": false,
  "routes": [{ "pattern": "*.example.com/*", "zone_name": "example.com" }],
  // The site's Worker, by its name in wrangler.jsonc.
  "services": [{ "binding": "OUTBOARD_SITE", "service": "my-site" }]
}
```

It has no assets, no secrets and no variables, and nothing else goes in
it. Leave `global_fetch_strictly_public` out of this one: without it, a
request for one of your other subdomains goes on to whatever answered it
before.

**3. One variable on the site's Worker**, in `wrangler.jsonc`:

```jsonc
"vars": {
  // Unchanged: where a branch's build really answers.
  "OUTBOARD_PREVIEW_URL": "https://{branch}-my-site.my-subdomain.workers.dev",
  // New: where people open it.
  "OUTBOARD_RELEASE_URL": "https://{branch}.example.com"
}
```

**4. Deploy both**: `main` as usual, and the router once, by hand:

```sh
npx wrangler deploy -c wrangler.releases.jsonc
```

The router only needs deploying again when Outboard's version changes
how it works, which the changelog will say. Open preview, and every
copied release link, now use the new address for releases started from
here on. A release that was already open has a build from before the
change, which can't sign anyone in at the new address: bring `main` into
its branch so it builds again, or publish it first.

How it behaves:

- `{branch}` is the same name as on `workers.dev`: the release "Spring
  pricing" is `outboard-spring-pricing.example.com`, and General updates'
  draft is `outboard-general.example.com`. Only names starting
  `outboard-` are passed on, so a release can never take the place of
  `www` or any other subdomain. A branch that isn't Outboard's keeps its
  `workers.dev` address.
- The lock and sign-in are the same as before. Someone signed out is sent
  to the live site to sign in and comes back to the release's address.
  Cookies are set for that one address, never for the whole domain.
- The `workers.dev` address still answers, behind the same lock. Outboard
  itself keeps reading builds there.
- The address is one level under the domain (`outboard-….example.com`)
  because Cloudflare's free certificate covers one level. A deeper
  pattern such as `https://{branch}.preview.example.com` works if you add
  a certificate for `*.preview.example.com` (Advanced Certificate Manager
  or Total TLS), with the DNS record named `*.preview` and the route
  `*.preview.example.com/*`. That also keeps the route away from your
  other subdomains.
- Responses at a release's address carry `X-Robots-Tag: noindex`.

**Your other subdomains.** The route `*.example.com/*` runs the router
for every proxied subdomain that has no more specific route. For any name
that doesn't start `outboard-` it does one thing: fetch the same request
on, to whatever answered it before. To keep a subdomain away from it
altogether, add a route for it with no Worker (dashboard: the domain ›
Workers Routes › Add route, `blog.example.com/*`, Worker: None). A more
specific route wins over the wildcard.

**What it costs.** Nothing on the live site: its pages are still served
as static files, with no Worker run. A page at a release's address takes
two short hops more than on `workers.dev` (router, then the site's
Worker), and each of your other proxied subdomains takes one (the
router).

Cloudflare's newer Worker Previews (`wrangler preview`) can serve previews
on a custom domain themselves. Outboard isn't tested on them yet (see the
note in step 7), so this guide stays on aliased versions.

## Single sign-on with Cloudflare Access

Optional. With it, the sign-in page gains **Continue with single sign-on**,
and people sign in with the account your team already uses (Google, say)
through [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/).
It is two variables and one Access application, with no change to the Worker entry.

How it works: Access stands in front of one address, `/outboard/sso`, on
the live hostname. Someone who opens it signs in with Access, which then
passes the request on with a token it signed. Outboard checks that token
(its signature against your team's published keys, the application it was
made for, the team that issued it, and its dates), finds the person in
`users.json` by the token's email, starts Outboard's own session for them
and sends them on. From then on it is the same session a passkey or a
sign-in link makes, so everything else works as before: the site's pages,
a release's preview and its lock, apps connected over MCP.

Who gets in is still `users.json`. Access says who someone is; their role
there says what they may do. Someone Access approves who isn't in
`users.json` is told to ask an admin, and nothing is written. Passkeys and
sign-in links keep working beside it, so the first admin and anyone
without the single sign-on account can still get in.

### 1. Add Google as a sign-in method

Skip this if your Zero Trust team already has the identity provider you want.

1. In the Cloudflare dashboard, open **Zero Trust**. A first visit asks
   you to pick a team name: that name is your **team domain**,
   `<team>.cloudflareaccess.com`.
2. Go to **Integrations › Identity providers** (older dashboards:
   **Settings › Authentication › Login methods**), choose **Add new** and
   **Google**.
3. Follow the panel's steps to create an OAuth client in Google Cloud. Its
   authorised redirect address is
   `https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`. Paste the
   client ID and secret back, save, and use **Test**.

### 2. Create the Access application

1. **Zero Trust › Access controls › Applications › Add an application ›
   Self-hosted**.
2. Name it, say, "Outboard sign-in". Add one public hostname: the live
   site's domain, with the path `outboard/sso`. Only that path. Not the
   whole site, and not `outboard/*` (see below).
3. Add a policy with the action **Allow** for the people who may sign in:
   emails ending in your company's domain, or a list of addresses. Being
   allowed here does not add anyone to Outboard.
4. Under the application's sign-in methods, choose Google. With one method
   and **Instant Auth** on, people skip Cloudflare's chooser page.
5. Save. Open the application again and copy its **Application Audience
   (AUD) Tag** from **Additional settings** (older dashboards: the
   **Overview** tab).

### 3. Tell Outboard

In `wrangler.jsonc`:

```jsonc
"vars": {
  "OUTBOARD_ACCESS_TEAM_DOMAIN": "acme.cloudflareaccess.com",
  "OUTBOARD_ACCESS_AUD": "4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2",
  "OUTBOARD_ACCESS_LABEL": "Google"
}
```

| Variable | Value |
| --- | --- |
| `OUTBOARD_ACCESS_TEAM_DOMAIN` | Your Zero Trust team domain. The team name alone (`acme`) works too. Find it under **Zero Trust › Settings** (the team name and domain). |
| `OUTBOARD_ACCESS_AUD` | The Access application's AUD tag, from step 2. It changes only if the application is deleted and made again. |
| `OUTBOARD_ACCESS_LABEL` | Optional. The provider's name on the button: `Google` makes it read **Continue with Google**. Unset, it reads **Continue with single sign-on**. Words only: Outboard ships no provider logos, which are trademarks and not openly licensed. |

None is a secret. The first two must both be set for single sign-on to be on. Set
`site.url` in `outboard.json` to the live address: the button shows only
there. Deploy, open `/outboard` on the live site, and choose **Continue
with single sign-on**.

### Why only `/outboard/sso`

Putting Access in front of all of `/outboard/*` breaks more than it
protects, and Outboard already checks every request itself:

- **A release's preview** forwards every `/outboard` request to the live
  Worker, server to server. Those requests carry Outboard's session, not
  an Access login, so Access would turn them away and the preview would
  stop working, lock included.
- **Requests signed in other ways** never pass a login page: MCP clients
  and agents with a bearer token (`/outboard/mcp`), the OAuth endpoints an
  app connects through (`/.well-known/oauth-authorization-server/outboard`,
  `/.well-known/oauth-protected-resource/outboard/mcp`,
  `/outboard/oauth/register`, `/outboard/oauth/authorize`,
  `/outboard/oauth/token`), Slack's signed events
  (`/outboard/slack/events`), a host's cron (`/outboard/api/tasks/tick`)
  and a preview's build check (`/outboard/api/build`).
- **Every visitor's page** loads `/outboard/loader.js`.

If your organisation requires Access over more than the one path anyway,
each address above needs a **Bypass** policy on the live hostname,
release previews will not work, and Outboard still reads the token on each
request as it does at `/outboard/sso`.

### workers.dev and preview addresses

Access protects the hostname you named, not the Worker. The Worker's
`workers.dev` address and its preview URLs reach the same code without
passing Access, which is why Outboard never believes the
`Cf-Access-Authenticated-User-Email` header: anyone could send it there.
Only the signed token counts, and a request without one is simply not
signed in through Access.

So on those addresses the button is not shown and `/outboard/sso` signs
nobody in. A release's preview needs neither: someone not signed in there
is sent to the live site's sign-in page, signs in (with single sign-on, a
passkey or a link) and is handed straight back to the same page.

A session lasts 30 days, and removing someone from the Access policy does
not end one already started. Remove them in Settings › People (or use Sign
out everywhere on their page) to end it at once.

### A provider of your own

Any other proxy or sign-in works the same way from the Worker entry, and
wins over the two variables:

```ts
export default withOutboard(astro, outboard, {
  identity: (request) => verifiedEmailFrom(request), // an email, or null
});
```

Verify whatever you read: a header a browser can send is not proof.
`cloudflareAccess({ teamDomain, aud })` from
`@nocodesupplyco/outboard/cloudflare` is the check Outboard uses, for an
entry that builds its own.

## How a preview behaves

- It runs no Outboard of its own. It answers `/outboard/loader.js` and
  `GET /outboard/api/build`, and forwards every other `/outboard` request
  to the live Worker. Updating Outboard is one deploy of `main`.
- It is locked to the team. A page asks the live Outboard who is signed
  in before it is served. Someone not signed in is sent to sign in on the
  live site and comes straight back.
- The Workflow and the cron trigger belong to the live Worker. Agent runs
  and scheduled tasks start there, whichever release they are for.

## What does not work on Workers

- **Who's here.** The faces of who is on the site, and the outline on a
  field someone is typing in, are kept in one Worker instance's memory.
  Two people served by different instances may not see each other.
  Comments, saves and their merging are unaffected. A shared store for it
  is not built.
- **The local secret and checkout.** There is no file system: the GitHub
  store and `OUTBOARD_SECRET` are required.
- **Playwright.** Screenshots go through the browser binding instead.

## Troubleshooting

- **`/outboard` says it needs `OUTBOARD_GITHUB_TOKEN`.** `OUTBOARD_GITHUB_REPO`
  is set and the secret is not. Run `wrangler secret put` and try again.
- **"No OUTBOARD_AGENT_WORKFLOW binding".** The `workflows` entry is
  missing, or its `binding` has another name.
- **"OutboardAgent runs on the Worker withOutboard made".** Export
  `OutboardAgent` from the same file as the `withOutboard` default export.
- **"Screenshots on a Worker need Browser Rendering".** Add the `browser`
  binding as `OUTBOARD_BROWSER` and pass `@cloudflare/puppeteer` to
  `withOutboard`. Agents still reply without it, with no picture.
- **`OUTBOARD_PREVIEW_URL must be an https address with {branch} in its host`.**
  Write it as `https://{branch}-my-site.my-subdomain.workers.dev`.
- **A preview shows the overlay but every action fails, or it shows an
  old Outboard.** Check `OUTBOARD_URL` is the live address and that
  `run_worker_first` lists `/outboard/*`.
- **A release's address on your own domain shows a certificate error.**
  The pattern is more than one level under the domain, or the wildcard
  record isn't proxied.
- **A release's address, or another subdomain, shows the live site.** The
  wildcard route is on the site's own Worker, whose static files answer
  first. Move it to the router Worker (`wrangler.releases.jsonc`). Taking a
  route out of `wrangler.jsonc` and deploying doesn't delete it in
  Cloudflare: delete it in the dashboard (the domain › Workers Routes).
- **Signing in from a release goes to the wrong domain.** Fixed in 0.1.7:
  `OUTBOARD_URL` now wins over the Astro config's `site`. Before it, a
  site whose `site` names a domain it hasn't moved to sent sign-in there.
- **A release's address says "Not found".** The deployed `main` doesn't
  have `OUTBOARD_RELEASE_URL` yet, or it doesn't match the address.
- **A release's address says it was built before releases had their own
  address** (before 0.1.7, signing in went round in a loop). The release's
  build is older than this setup. Bring `main` into its branch so it
  builds again.
- **Error 522 or 523 at a release's address.** The router isn't deployed
  or has no route, so the request went to the placeholder record.
- **A release has no preview.** Check Preview Builds are on, the Preview
  command ran in the build's log, and the address it printed matches
  `OUTBOARD_PREVIEW_URL`.
- **Comments on General updates are refused.** The default branch is
  protected. Add the token's account, or the GitHub App, to the rule's
  bypass list.
- **Error 1102, "Worker exceeded resource limits".** Check the Worker is
  on the paid plan and `limits.cpu_ms` is set.
- **Error 1042 when the agent reads a preview.** Add
  `global_fetch_strictly_public` to `compatibility_flags`.
- **Single sign-on comes back with "couldn’t tell who you are".** The
  request reached Outboard without a token Outboard accepts. Check the
  Access application covers `outboard/sso` on the live hostname, that
  `OUTBOARD_ACCESS_AUD` is that application's AUD tag and
  `OUTBOARD_ACCESS_TEAM_DOMAIN` your team's domain, and that you opened
  the live address, not `workers.dev`.
- **Single sign-on says your email "isn’t one of the site’s people".**
  Access approved you; Outboard doesn't know you. An admin adds you in
  Settings › People, with the same email your sign-in account uses.
- **Variables are undefined.** Outboard reads `process.env`. That needs
  `nodejs_compat` and a `compatibility_date` of 2025-04-01 or later.

## What was checked, and what was not

Not checked: `OUTBOARD_CLOUDFLARE_TOKEN` against a real failed build. The
log endpoint and the link a failed check carries are read from
Cloudflare's documentation and from successful checks.

The binding and option names in this guide are the ones the code reads
(`packages/outboard/src/cloudflare`). The Wrangler keys (`workflows`,
`browser`, `assets.run_worker_first` with a negative pattern, `limits.cpu_ms`,
`triggers.crons`), the plan limits, the `WORKERS_CI_BRANCH` and
`WORKERS_CI_COMMIT_SHA` build variables and the `process.env` rule were
read against Cloudflare's documentation in December 2026. Releases on
your own domain: the first shape (the route on the site's own Worker,
0.1.4) was run on a live zone and failed there, because static files
answer before the Worker. The router Worker replaced it in 0.1.6. On the
live zone the relay to a release's build, the certificate and `noindex`
were seen working; the router itself is tested in this repository with
each Worker stood in for (`packages/outboard/test/release-route.test.ts`)
and had not been run on a live zone when 0.1.6 shipped. Single sign-on:
the Access token's header, signing-key address and claims were read
against Cloudflare's documentation; it was tested against tokens signed in
the test suite, not against a live Access application, and the
dashboard's menu names move. Not verified:
the Preview command on a newly connected Worker (see the note in step 7),
the exact labels in the Builds settings page, and the Astro adapter
options on versions other than `@astrojs/cloudflare` 14 with Astro 7.
