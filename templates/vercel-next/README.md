# Outboard on Vercel

A one-page Next.js site with [Outboard](https://github.com/nocodesupplyco/outboard) on it: sign in on the live
site, comment on it, edit it in place, and ask an agent for changes.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fnocodesupplyco%2Foutboard%2Ftree%2Fmain%2Ftemplates%2Fvercel-next&project-name=outboard-site&repository-name=outboard-site)

## What the button does

1. Copies this site into a new repository on your GitHub.
2. Builds it and puts it online on your Vercel account, and builds again on
   every push. A release's branch gets its own preview.

## Then, once

Open `/outboard` on your new site. It says what is left:

1. Make a GitHub token for the new repository, from the link on that page.
2. Add it to the project as `OUTBOARD_GITHUB_TOKEN` (Settings, then
   Environment Variables, for every environment) and redeploy.
3. Reload the page, enter your name and email, and paste the token once
   more to show the site is yours. You are its admin; save a passkey when
   it offers.

That is all Outboard needs. Vercel tells it the repository and the live
address, and it signs sessions with a key made from the token.

## Later

- **Your own domain**: add it in Vercel (Settings, then Domains).
- **The built-in agent**: `npm i @anthropic-ai/sdk`, and add
  `ANTHROPIC_API_KEY`.
- **Check it**: `npx @nocodesupplyco/outboard doctor --url https://your-site`.

The page is `app/page.tsx`.

This folder is generated from `examples/starter-next` by
`scripts/make-templates.mjs` in Outboard's repository.
