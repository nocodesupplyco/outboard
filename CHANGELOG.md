# Changelog

What changed in `@nocodesupplyco/outboard`, newest first. While Outboard
is 0.x, a minor version (0.1 to 0.2) may change a file format, an option
or a route; this file says so when one does.

## Unreleased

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
