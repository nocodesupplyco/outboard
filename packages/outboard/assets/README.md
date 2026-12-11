# Outboard's served assets

Outboard serves these itself under `/outboard/fonts/` (`src/server/assets.ts`), so
the overlay and the sign-in page look the same on every site and work offline.

- `Geist-latin.woff2` and `GeistMono-latin.woff2` — Geist and Geist Mono by
  Vercel with Basement Studio (https://github.com/vercel/geist-font), the
  variable fonts (weights 100–900) subset to latin plus arrows and a few
  symbols. SIL Open Font License 1.1, `Geist-OFL.txt`.

- `themes/*.woff2` — the built-in themes' fonts (themes), latin subsets from
  Fontsource: Space Grotesk and Space Mono (Dial), IBM Plex Sans and IBM Plex
  Mono (Banner), Inter and JetBrains Mono (Ledger), DM Sans and DM Mono
  (Capsule). Each is served under `/outboard/fonts/themes/` and loads only
  while its theme is the one picked. SIL Open Font License 1.1,
  `themes/OFL.txt`.
