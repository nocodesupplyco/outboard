---
name: outboard-deploy
description: Put a site with Outboard online (Cloudflare Workers), or find out why a hosted Outboard isn't working. Use when asked to deploy, host, go live, set up previews, or fix Outboard's hosting.
---

# Putting a site with Outboard online

You are a coding agent in the site's repository. Outboard's own commands do
the work; you run them, read what they print, and hand the person the few
steps only they can do. Run every command in the site's folder (where its
`package.json` is).

## What only the person can do

Ask for these when a command says so, never before, and never ask them to
paste a secret into the chat.

- Sign in to Cloudflare: `npx wrangler login` opens their browser.
- Make the GitHub token: `deploy` prints a filled-in link. They choose
  "Only select repositories", pick the site's repository, press Generate,
  then run `npx wrangler secret put OUTBOARD_GITHUB_TOKEN` themselves and
  paste it there.
- Install Cloudflare's GitHub app on the repository's owner, once, if
  `deploy cloudflare --builds` says it couldn't connect.
- Open the sign-in link and save a passkey.

## Steps

1. Outboard must be set up: `outboard/outboard.json` exists. If not, run
   `npm create outboard` first.
2. The repository must be on GitHub with a remote named `origin`.
3. See what will happen: `npx @nocodesupplyco/outboard deploy cloudflare --dry-run`
4. Do it: `npx @nocodesupplyco/outboard deploy cloudflare`
   It installs the adapter and wrangler, writes `src/worker.ts`,
   `wrangler.jsonc` and `scripts/upload-preview.mjs`, edits the Astro
   config, builds, deploys, makes `OUTBOARD_SECRET` and sets it on the
   Worker, and deploys again with the site's address. It ends with "Left
   to do": do what you can, and pass the rest to the person word for word.
   Add `--screenshots` only if they want the agent's before and after
   pictures (Cloudflare's Browser Rendering).
5. It prints the person's sign-in link once. Give it to them as it is. It is
   a password for 7 days: don't put it in a commit, a file or a log.
6. Commit the changed files and push to the live branch.
7. Connect builds: `npx @nocodesupplyco/outboard deploy cloudflare --builds`
   If it can't, it prints the same settings for Cloudflare's dashboard:
   give those to the person.
8. Check: `npx @nocodesupplyco/outboard doctor`
   Each line is `ok` or `FIX` with what to do. Fix, deploy
   (`npx wrangler deploy` after a build, or push), and run it again until
   it exits 0.

`deploy cloudflare` is safe to run again: it keeps files and secrets that
are there, and never replaces `OUTBOARD_SECRET` (a new one signs everyone
out).

## Rules

- Never print, echo, commit or write to a file: `OUTBOARD_SECRET`, the
  GitHub token, a model key, or a sign-in link. Secrets go to the host
  with `wrangler secret put`, typed by the person or piped by the command.
- Plain values (`OUTBOARD_URL`, `OUTBOARD_GITHUB_REPO`,
  `OUTBOARD_DEFAULT_BRANCH`, `OUTBOARD_PREVIEW_URL`) live in
  `wrangler.jsonc`'s `vars`, not the dashboard: a deploy removes
  dashboard-only ones.
- The Worker needs Cloudflare's Workers Paid plan. Error 1102 means it
  isn't on it.
- Don't write Outboard's files in `outboard/` by hand, other than what
  these commands change.

## Optional, after it works

- The built-in agent: `npm i @anthropic-ai/sdk`, and the person runs
  `npx wrangler secret put ANTHROPIC_API_KEY`.
- Releases on the site's own domain, emailed sign-in links, Slack: see
  `docs/outboard/deploy-cloudflare.md` in Outboard's repository
  (https://github.com/nocodesupplyco/outboard).

## Other hosts

This command knows Cloudflare Workers with an Astro site. For Vercel,
Netlify or a container, follow "Hosting it for a team" in the package's
README (`node_modules/@nocodesupplyco/outboard/README.md`): set
`OUTBOARD_SECRET`, `OUTBOARD_GITHUB_REPO`, `OUTBOARD_GITHUB_TOKEN` and
`OUTBOARD_URL` with the host's own command line, then check with
`npx @nocodesupplyco/outboard doctor --url https://the-live-site`.
