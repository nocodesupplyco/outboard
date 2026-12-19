# Outboard on Cloudflare Workers

A one-page Astro site with [Outboard](https://github.com/nocodesupplyco/outboard) on it: sign in on the live
site, comment on it, edit it in place, and ask an agent for changes.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/nocodesupplyco/outboard/tree/main/templates/cloudflare-astro)

## What the button does

1. Copies this site into a new repository on your GitHub.
2. Builds it and puts it online as a Worker on your Cloudflare account, and
   builds again on every push.

It asks for no keys: the one Outboard needs is for the new repository,
which doesn't exist until the button has run.

## Then, once

Open `/outboard` on your new site. It says what is left:

1. Make a GitHub token for the new repository, from the link on that page.
2. Add it to the Worker as a secret named `OUTBOARD_GITHUB_TOKEN`
   (Settings, then Variables and Secrets).
3. Reload the page, enter your name and email, and paste the token once
   more to show the site is yours. You are its admin; save a passkey when
   it offers.

That is all Outboard needs. It works out the repository from the build and
signs sessions with a key made from the token.

## Later

- **Your own domain**: add it to the Worker in Cloudflare's dashboard
  (Settings, then Domains & Routes), then set the site's address in
  Outboard's Settings.
- **Releases with previews**: clone your repository and run
  `npx @nocodesupplyco/outboard deploy cloudflare` once. It adds the two addresses a
  release's preview needs to `wrangler.jsonc`, and
  `npx @nocodesupplyco/outboard deploy cloudflare --builds` sets the preview command.
- **The built-in agent**: `npm i @anthropic-ai/sdk`, and add
  `ANTHROPIC_API_KEY` as a secret.
- **Check it**: `npx @nocodesupplyco/outboard doctor`.

The Worker needs Cloudflare's Workers Paid plan (an agent's turn runs longer
than the free plan allows). The page is `src/pages/index.astro`.

This folder is generated from `examples/starter-astro` by
`scripts/make-templates.mjs` in Outboard's repository.
