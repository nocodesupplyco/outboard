# Outboard starter: Astro

One page that says Outboard is running, and is the first thing to edit.

From the repository's root, after `pnpm install` and `pnpm build`:

```sh
pnpm --filter outboard-astro-starter dev   # http://localhost:4420, sign in at /outboard
```

Sign in as `cobie@example.com`. On your own machine the sign-in link
shows on the page.

Outboard is one line in `astro.config.mjs`: `integrations: [outboard()]`.
It adds the route under `/outboard` and its loader to every page.

- The page is `src/pages/index.astro`, with `src/styles.css` beside it.
- Outboard's files are in `outboard/`: `users.json` names who can sign in,
  `outboard.json` holds the settings. Change the address in `users.json`
  to yours.
- `astro dev` needs no adapter. A production build does, because the
  `/outboard` route is rendered on request: add one, for example
  `@astrojs/node`.

`astro.config.mjs` points Outboard at the `outboard/` folder beside it, so
this starter keeps its own files while it sits in this repository. In a site
of its own the default, `outboard/` at the repository root, is the same place.

To copy this starter into a repository of its own, change
`"@nocodesupplyco/outboard": "workspace:*"` in `package.json` to a
published version, such as `^0.1.0`.

Run this way, Outboard keeps its changes in the local checkout, which is
for development and staging. For a live site, see Hosting it for a team in
[the package README](../../packages/outboard/README.md).
