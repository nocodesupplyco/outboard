<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./.github/outboard-logotype-dark.svg">
  <img src="./.github/outboard-logotype.svg" alt="Outboard" width="220">
</picture>

# Ship from anywhere

Every CMS asks you to leave your site to manage it. Outboard is a small toolbar that bolts onto the site itself.

Your team signs in on the
live site, pins a comment to the thing they mean, edits words in place, or
mentions an agent that makes the change and replies with a screenshot.
Changes gather in a release, which has its own preview and publishes when
you say so. It is built for a phone first and works the same on a desktop.
Everything it keeps (comments, people, settings, releases) is a file in an
`outboard/` folder in your repository, and every change is a commit, so
there is no database and no outside service to run. It is open source
under the MIT licence, and a site can extend it with its own mods and
themes.

> Outboard is at 0.1.0, an early release. While it is 0.x, things may still
> change between minor versions. See the [changelog](CHANGELOG.md).

## Quick start

In your site's folder, with Node 20 or later:

```sh
npm create outboard
```

It asks for the email you will sign in with, installs
`@nocodesupplyco/outboard`, sets it up with you as admin, and adds it to
the site:

| Your site | What it does |
| --- | --- |
| Plain HTML | nothing more; run `npx @nocodesupplyco/outboard serve` |
| Astro | adds `outboard()` to `integrations` in your Astro config |
| Next.js 16 or later | adds the route handler and `proxy.ts`, wraps your config in `withOutboard`, and puts the loader's script tag in the layout |
| Anything else | nothing more; run `npx @nocodesupplyco/outboard serve --proxy http://localhost:3000` in front of your own server |

What it changes in your own files is left uncommitted for you to read. To
do each step by hand instead, see [the package
README](packages/outboard/README.md#by-hand).

Open `/outboard` on your site and sign in with that email. On your own
machine the sign-in link shows on the page.

What runs on your machine keeps its changes in the local checkout, which
is for development and staging. A live site for a team keeps them in its
GitHub repository instead: see the next section.

## Put it online

### A new site, in one click

A button will copy a one-page site with Outboard into a new repository of
yours, build it and put it online, asking for no keys.

<!-- The buttons return with the 0.1.10 release: the templates install that version from npm.
| Cloudflare Workers (Astro) | Vercel (Next.js) |
| --- | --- |
| [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nocodesupplyco/outboard/tree/main/templates/cloudflare-astro) | [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fnocodesupplyco%2Foutboard%2Ftree%2Fmain%2Ftemplates%2Fvercel-next&project-name=outboard-site&repository-name=outboard-site) |
-->

The buttons arrive with the next release (0.1.10): the templates in
[`templates/`](templates) install that version from npm.

Then open `/outboard` on the new site. It walks you through the one step
left: a GitHub token for the new repository, given to the host as
`OUTBOARD_GITHUB_TOKEN`. Paste the token once more on that page to show
the site is yours, and you are its admin. Outboard works out the rest (the
repository, and a signing key made from the token). The templates are in
[`templates/`](templates).

### A site you already have

A live Outboard needs a host that runs code for `/outboard`, the site's
repository on GitHub, and its GitHub token. On Cloudflare Workers with an Astro
site, one command does the setup, using wrangler's own sign-in:

```sh
npx wrangler login                                      # once: opens your browser
npx @nocodesupplyco/outboard deploy cloudflare          # the Worker's files, its secret, the deploy, your sign-in link
git add -A && git commit -m "Host on Cloudflare" && git push
npx @nocodesupplyco/outboard deploy cloudflare --builds # each push builds the site, each release gets a preview
npx @nocodesupplyco/outboard doctor                     # checks it all, with a fix for each problem
```

It makes `OUTBOARD_SECRET` and sets it on the Worker without showing it,
and gives you a filled-in link for the one GitHub token it needs. Add
`--dry-run` to see what it would do first. It needs the Workers Paid plan
and `@astrojs/cloudflare` 14.

Or ask your coding agent (Claude Code, Codex, Cursor) to "put this site
online": the package carries its instructions in
`node_modules/@nocodesupplyco/outboard/skills/deploy/SKILL.md`, and the
`AGENTS.md` that setup writes points to them. The sign-ins stay yours.

- [Deploying on Cloudflare Workers](docs/outboard/deploy-cloudflare.md):
  every step those commands take, for doing it by hand or changing it
  after, and [releases on your own
  domain](docs/outboard/deploy-cloudflare.md#releases-on-your-own-domain)
  (`https://outboard-spring-pricing.example.com` in place of
  `workers.dev`).
- [Single sign-on with Cloudflare
  Access](docs/outboard/deploy-cloudflare.md#single-sign-on-with-cloudflare-access):
  sign in with Google, or any provider Access offers, from two variables.
- [Hosting it for a team](packages/outboard/README.md#hosting-it-for-a-team):
  the same on any other host (Vercel, Netlify, a container), set up by
  hand, and how signing in works. `doctor --url https://your-site.example`
  checks a site on any host.

## Where to go next

- [The package README](packages/outboard/README.md): each binding in
  full, how it works day to day, agents and MCP, hosting for a team, and
  every setting, variable and command.
- [Themes](packages/outboard/THEMES.md), and mods in `outboard/mods/`.
- [Contributing](CONTRIBUTING.md), and [the rules a change is held
  to](AGENTS.md).
- [Security](SECURITY.md): how to report a problem privately.
- [Changelog](CHANGELOG.md).

## Try the starters

```sh
git clone https://github.com/nocodesupplyco/outboard
cd outboard
pnpm install
pnpm build
pnpm dev          # the Astro starter, on http://localhost:4420
```

`pnpm --filter outboard-next-starter dev` and `pnpm --filter
outboard-html-starter dev` run the Next.js and plain HTML ones (on ports
4600 and 4410). All three are the same welcome page.

Open the address it prints, go to `/outboard`, and sign in as
`cobie@example.com`. The sign-in link shows on the page.

## Make it yours

Outboard is meant to be changed. In order of effort:

1. **Settings**, in the app or in `outboard/outboard.json`: tabs, how the
   Content panel is organised, the theme, roles, agents and their
   instructions.
2. **Mods**, in `outboard/mods/`: a tab, a Settings page, a command, a
   block type or a theme, written against `@nocodesupplyco/outboard/mods`.
   This repository's [`outboard/mods/index.tsx`](outboard/mods/index.tsx)
   is an example.
3. **Eject a piece**: `npx @nocodesupplyco/outboard eject content` copies one
   of Outboard's own panels into your repository to edit.
4. **Fork it.**

## What's here

| Folder | What it is |
| --- | --- |
| `packages/outboard` | Outboard: the server, the overlay people see, the command |
| `packages/models` | The one place a model provider is set up |
| `packages/data` | How Outboard reads and writes structured content, for sites that keep it as files |
| `examples` | Starters: the same welcome page on Astro, Next.js and plain HTML |
| `fixtures` | Sample content the tests run on |
| `docs` | The contracts Outboard is built to, its design brief, and the Cloudflare guide |

## Working on Outboard

```sh
pnpm build       # every package
pnpm test        # every package's tests
pnpm typecheck
```

Node 20 or later, and pnpm. [`CONTRIBUTING.md`](CONTRIBUTING.md) says how
to send a change.

## Licence

MIT, © No-Code Supply Co.
