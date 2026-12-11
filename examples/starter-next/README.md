# Outboard starter: Next.js

One page that says Outboard is running, and is the first thing to edit.

From the repository's root, after `pnpm install` and `pnpm build`:

```sh
pnpm --filter outboard-next-starter dev   # http://localhost:4600, sign in at /outboard
```

Sign in as `cobie@example.com`. On your own machine the sign-in link
shows on the page.

Outboard is four small edits to an app-router site, on Next.js 16 or
later:

- `app/outboard/[[...path]]/route.ts`: `export const { GET, HEAD, POST, PUT,
  PATCH, DELETE } = outboard();`
- `next.config.mjs`: `export default withOutboard({ … })`. In `next dev`
  every element of the site's own JSX carries its file and line, so an edit
  finds its words, and Outboard stays out of the server bundle.
- `app/layout.tsx`: `<script src="/outboard/loader.js" defer />` in `<body>`.
- `proxy.ts`: `export { proxy } from "@nocodesupplyco/outboard/next/gate";`,
  so a release's preview is for signed-in teammates only. The live site
  and `next dev` pass straight through.

The page is `app/page.tsx`, with `app/globals.css` beside it. `app/team`
is a page only signed-in people see, with something more for admins.
Outboard's files are in `outboard/`: change the address in `users.json` to
yours.

`next.config.mjs` points Outboard at the `outboard/` folder beside it while
`next dev` runs, so this starter keeps its own files while it sits in this
repository. In a site of its own the default, `outboard/` at the repository
root, is the same place.

To copy this starter into a repository of its own, change
`"@nocodesupplyco/outboard": "workspace:*"` in `package.json` to a
published version, such as `^0.1.0`.

Run this way, Outboard keeps its changes in the local checkout, which is
for development and staging. For a live site, see Hosting it for a team in
[the package README](../../packages/outboard/README.md).
