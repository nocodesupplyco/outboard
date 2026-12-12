# create-outboard

Sets [Outboard](https://github.com/nocodesupplyco/outboard) up on a site
in one step. In your site's folder, with Node 20 or later:

```sh
npm create outboard
```

It looks at the site (Astro, Next.js 16 or later, plain HTML, or anything
else), asks for the email you will sign in with, installs
`@nocodesupplyco/outboard`, runs its `init`, and adds Outboard to the
site's own config. Then it says how to start the site and where to sign
in.

To answer ahead of time: `npm create outboard -- --email you@example.com`
(also `--name` and `--site`). It never overwrites a file of Outboard's,
and what it changes in the site's own files is left uncommitted for you
to read.
