// Outboard's theme: ten base tokens, and every other value the overlay
// and the sign-in page draw computed from them. A site changes the base
// tokens — in outboard.json's `theme`, or as CSS custom properties on the
// `outboard-app` element — and the whole design follows: corners nest from
// one radius, padding is multiples of one unit, the type scale steps from one
// size, the neutrals are mixes of one light and one dark, and the release
// colours are a wheel turned from one hue at one saturation. Nothing else is a
// public name; the derived tokens may change between versions.
//
// Lengths in the sheet are multiplied by `--outboard-zoom`, the factor the
// overlay draws at (scale.ts: touch, a wide page, the text size), so a base
// token set from outside is scaled the same as the rest. The sign-in page sets
// it to 1.25 on touch.

/** The base tokens, as a site sets them. Every key is optional. */
export interface Theme {
  /** The preset the dock is drawn in (themes): one of Outboard's own, or a mod's
   *  from outboard/mods/themes/. Unset is Harbor, the dock as it has always been. */
  name?: string;
  color?: { hue?: number; saturation?: number; light?: string; dark?: string; scheme?: "auto" | "light" | "dark" };
  font?: { primary?: string; accent?: string; size?: string };
  radius?: { base?: string };
  space?: { unit?: string };
}

/** Each base token's custom property, and its value as Outboard ships. */
export const THEME_TOKENS = {
  "color.hue": ["--outboard-color-hue", "162"],
  "color.saturation": ["--outboard-color-saturation", "1"],
  "color.light": ["--outboard-color-light", "#f0eee6"],
  "color.dark": ["--outboard-color-dark", "#1d1c1a"],
  "color.scheme": ["--outboard-color-scheme", "auto"],
  "font.primary": ["--outboard-font-primary", '"Outboard Geist", system-ui, -apple-system, "Segoe UI", sans-serif'],
  "font.accent": ["--outboard-font-accent", '"Outboard Geist Mono", ui-monospace, "SF Mono", Menlo, monospace'],
  "font.size": ["--outboard-font-size", "12px"],
  "radius.base": ["--outboard-radius-base", "4px"],
  "space.unit": ["--outboard-space-unit", "3px"],
} as const;
export type ThemeKey = keyof typeof THEME_TOKENS;

const LENGTH = /^\d+(\.\d+)?px$/;
/** A colour value: hex or one colour function of plain numbers; nothing that could close the rule. */
const COLOR = /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\([0-9.,%/\s+-]+\))$/i;
const FONT = /^[\w\s"',.-]+$/;
/** A theme's name, as outboard.json and a mod's folder have it. */
export const THEME_NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** outboard.json's `theme` → the tokens it sets, each checked; a bad value is reported and left out. */
export function parseTheme(raw: unknown, warn: (message: string) => void = () => {}): Theme {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Theme = {};
  const get = (group: string, key: string): unknown => {
    const g = (raw as Record<string, unknown>)[group];
    return g && typeof g === "object" ? (g as Record<string, unknown>)[key] : undefined;
  };
  const bad = (key: string, v: unknown, why: string) => warn(`outboard.json › theme.${key}: ${JSON.stringify(v)} is not ${why}; Outboard's own value stands.`);
  const num = (key: string, v: unknown, min: number, max: number): number | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max) return v;
    bad(key, v, `a number from ${min} to ${max}`);
    return undefined;
  };
  const str = (key: string, v: unknown, re: RegExp, why: string): string | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === "string" && v.length <= 200 && re.test(v.trim())) return v.trim();
    bad(key, v, why);
    return undefined;
  };
  const len = (key: string, v: unknown, max: number): string | undefined => {
    const s = str(key, v, LENGTH, "a length in px");
    return s !== undefined && Number.parseFloat(s) > max ? (bad(key, v, `a length up to ${max}px`), undefined) : s;
  };
  const color = {
    hue: num("color.hue", get("color", "hue"), 0, 360),
    saturation: num("color.saturation", get("color", "saturation"), 0, 2),
    light: str("color.light", get("color", "light"), COLOR, "a colour"),
    dark: str("color.dark", get("color", "dark"), COLOR, "a colour"),
    scheme: str("color.scheme", get("color", "scheme"), /^(auto|light|dark)$/, '"auto", "light" or "dark"') as "auto" | "light" | "dark" | undefined,
  };
  const font = {
    primary: str("font.primary", get("font", "primary"), FONT, "a font family list"),
    accent: str("font.accent", get("font", "accent"), FONT, "a font family list"),
    size: len("font.size", get("font", "size"), 24),
  };
  const radius = { base: len("radius.base", get("radius", "base"), 24) };
  const name = (raw as Record<string, unknown>).name;
  if (name !== undefined) {
    if (typeof name === "string" && THEME_NAME.test(name)) out.name = name;
    else bad("name", name, "a theme's name: lowercase letters, digits and dashes");
  }
  const space = { unit: len("space.unit", get("space", "unit"), 12) };
  const keep = <T extends object>(o: T): T | undefined => {
    const e = Object.entries(o).filter(([, v]) => v !== undefined);
    return e.length ? (Object.fromEntries(e) as T) : undefined;
  };
  for (const [k, v] of [["color", keep(color)], ["font", keep(font)], ["radius", keep(radius)], ["space", keep(space)]] as const) if (v) (out as Record<string, unknown>)[k] = v;
  return out;
}

/** A theme's values by token key. */
export function themeValues(theme: Theme): Partial<Record<ThemeKey, string>> {
  const out: Partial<Record<ThemeKey, string>> = {};
  for (const key of Object.keys(THEME_TOKENS) as ThemeKey[]) {
    const [group, name] = key.split(".") as [keyof Theme, string];
    const v = (theme[group] as Record<string, unknown> | undefined)?.[name];
    if (v !== undefined) out[key] = String(v);
  }
  return out;
}

/** The custom properties a theme sets, as declarations. */
export function themeDeclarations(theme: Theme): string {
  return Object.entries(themeValues(theme))
    .map(([k, v]) => `${THEME_TOKENS[k as ThemeKey][0]}: ${v};`)
    .join(" ");
}

// -------------------------------------------------------------- the wheel

/** A release colour on the wheel: its turn from the base hue, and its
 *  lightness and chroma in light and dark — one lightness each (OKLCH 0.53,
 *  0.76; the live site's green a touch darker), a muted chroma, the cool hues
 *  lowest, so they sit with the warm greys. White on each ≥ 5:1; in dark mode
 *  each takes a dark ink of its own hue. */
const WHEEL: Record<string, [turn: number, l: number, c: number, dl: number, dc: number]> = {
  green: [0, 0.517, 0.103, 0.72, 0.128],
  clay: [-120.2, 0.53, 0.13, 0.761, 0.123],
  amber: [-95, 0.53, 0.117, 0.761, 0.114],
  olive: [-61.3, 0.531, 0.1, 0.761, 0.095],
  moss: [-31.9, 0.529, 0.09, 0.759, 0.084],
  teal: [33, 0.53, 0.08, 0.761, 0.076],
  blue: [78.5, 0.53, 0.091, 0.761, 0.085],
  indigo: [110.4, 0.53, 0.101, 0.761, 0.094],
  violet: [137.8, 0.531, 0.11, 0.76, 0.104],
  plum: [172.9, 0.529, 0.111, 0.761, 0.104],
  rose: [-146.8, 0.53, 0.129, 0.76, 0.124],
};
/** Each release colour's turn from the base hue, for a picture of the wheel (Settings › Theme). */
export const WHEEL_TURNS: readonly (readonly [name: string, turn: number])[] = Object.entries(WHEEL).map(([n, [t]]) => [n, t] as const);
const hueOf = (turn: number) => (turn === 0 ? "var(--outboard-color-hue)" : `calc(var(--outboard-color-hue) ${turn < 0 ? "-" : "+"} ${Math.abs(turn)})`);
const chromaOf = (c: number) => `calc(${c} * var(--outboard-color-saturation))`;
function wheel(dark: boolean): string {
  return Object.entries(WHEEL)
    .map(([name, [turn, l, c, dl, dc]]) => {
      const h = hueOf(turn);
      const ink = dark ? `oklch(0.22 ${chromaOf(0.03)} ${h})` : "#fff";
      return `--rel-${name}: oklch(${dark ? dl : l} ${chromaOf(dark ? dc : c)} ${h}); --rel-${name}-ink: ${ink};`;
    })
    .join("\n  ");
}

// -------------------------------------------------------------- the sheet

const L = "var(--outboard-color-light)";
const D = "var(--outboard-color-dark)";
const mix = (a: string, p: number, b: string) => `color-mix(in oklab, ${a} ${p}%, ${b})`;
const tint = (a: string, p: number) => mix(a, p, "transparent");

/** Every literal length times the zoom (lengths of 0 stay as they are). */
const zoomed = (css: string) => css.replace(/(?<![\w.-])(\d*\.?\d+)px\b/g, (m, n: string) => (Number(n) === 0 ? m : `calc(${n}px * var(--outboard-zoom))`));

/** The release's markers, masks over the release's colour on the mark's 101 by 82 box. `SHAPE` is the outer form of Outboard's mark
 *  (a superellipse of exponent 3.5); `MARK` adds the bar cutout, drawn 40 by 16 where the logo's is 32 by 12 so it still reads at 9px. */
const OUTER = "M101 41L101 51L101 56L100 60L99 63L98 66L97 69L96 71L94 73L92 75L90 76L87 78L84 79L81 80L78 81L74 81L69 82L63 82L51 82L38 82L32 82L27 81L23 81L20 80L17 79L14 78L11 76L9 75L7 73L5 71L4 69L3 66L2 63L1 60L0 56L0 51L0 41L0 31L0 26L1 22L2 19L3 16L4 13L5 11L7 9L9 7L11 6L14 4L17 3L20 2L23 1L27 1L32 0L38 0L50 0L63 0L69 0L74 1L78 1L81 2L84 3L87 4L90 6L92 7L94 9L96 11L97 13L98 16L99 19L100 22L101 26L101 31Z";
const mask = (d: string) => `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 101 82'%3E%3Cpath fill-rule='evenodd' d='${d}'/%3E%3C/svg%3E")`;
const SHAPE = mask(OUTER);
const MARK = mask(`${OUTER}M30.5 49H70.5V65H30.5Z`);

/** The derived tokens on `sel`, light first; dark under the colour-scheme query. */
export function themeSheet(sel: string): string {
  const base = Object.values(THEME_TOKENS)
    .map(([prop, v]) => `${prop}: ${v};`)
    .join(" ");
  const light = zoomed(`
  --outboard-zoom: 1;
  color-scheme: light;
  --font-sans: var(--outboard-font-primary);
  --font-mono: var(--outboard-font-accent);
  /* Type: one size, and the scale from it — 12/18 body and labels, 11/16 secondary, mono 10.5/14 details. */
  --t: calc(var(--outboard-font-size) * var(--outboard-zoom)); --lh: calc(var(--t) * 1.5);
  --ts: calc(var(--t) * 11 / 12); --lhs: calc(var(--t) * 4 / 3);
  --tm: calc(var(--t) * 0.875); --lhm: calc(var(--t) * 7 / 6);
  --wt: 550; --wts: 500;
  --text-md: var(--t); --leading-md: var(--lh);
  --text-sm: var(--ts); --leading-sm: var(--lhs);
  /* Size: a unit every padding and gap is a multiple of; controls from the line they hold. */
  --u: calc(var(--outboard-space-unit) * var(--outboard-zoom));
  /* Spacing reaches the gaps between things at full pace, the sides at half (--ui), and never the
     chrome (--uf): the dock, its release head, the toolbar and a panel's header keep 3px so their
     icons and labels always fit. */
  --uf: calc(3px * var(--outboard-zoom));
  --ui: calc((3px + (var(--outboard-space-unit) - 3px) / 2) * var(--outboard-zoom));
  --h: calc(var(--lh) + 10px); --hs: calc(var(--lh) + 6px); --av: var(--hs); --chip: calc(var(--lh) + 2px);
  --row: calc(var(--lh) + 4px);
  --pin: var(--row); --pin-hit: 2px;
  --sbw: 320px;
  /* Corners nest, inner radius plus padding equals outer: a control in a track (2px in) in a shell (a unit more); the dock's card twice a control, the dock a unit more. */
  --r: calc(var(--outboard-radius-base) * var(--outboard-zoom)); --rin: var(--r);
  --rseg: calc(var(--r) + 2px); --rpop: calc(var(--rseg) + var(--u));
  --rdock: calc(var(--r) * 2); --rtray: calc(var(--rdock) + var(--uf));
  /* The neutrals: one light, one dark, and the steps between. Cards are the light drawn toward white. */
  --paper: ${mix(L, 13.1, "#fff")};
  --ink: ${D};
  --muted: ${mix(D, 65.1, L)};
  --faint: ${mix(D, 59.2, L)};
  --rule-c: ${mix(D, 1.3, L)};
  --surface: ${L};
  --shell: ${mix(L, 77, "#fff")};
  --field: ${tint(D, 3.5)};
  --well: ${tint(D, 4.5)};
  --accent: var(--ink);
  --accent-ink: ${L};
  --accent-soft: ${tint(D, 7)};
  /* Mentions and scrollbars are warm: the neutral mixed halfway to amber. */
  --warm: ${mix("var(--warn)", 50, D)};
  --mention: ${tint("var(--warm)", 11)};
  --scroll: ${tint("var(--warm)", 19)}; --scroll-hover: ${tint("var(--warm)", 33)};
  /* States are meanings, not the brand: they keep their hue whatever the theme. */
  --ok: #1d7a55; --ok-ink: #fff;
  --warn: #96621c;
  --danger: #b3362b; --danger-ink: #fff;
  /* The pen's red: drawn on the site, not the overlay, so one value in both schemes. */
  --pen: #e0301e;
  --ok-soft: ${tint("var(--ok)", 10)};
  --danger-soft: ${tint("var(--danger)", 8)};
  --highlight: rgba(210, 154, 85, 0.32);
  --hud-line: ${mix(D, 1.3, L)};
  --hud-active: ${mix(D, 0.2, L)};
  --shade: ${D};
  --hud-shadow: 0 12px 40px ${tint(D, 14)}, 0 1px 2px rgba(0, 0, 0, 0.05);
  --shadow-overlay: 0 8px 24px ${tint(D, 14)};
  --edge: ${tint(D, 6.5)};
  --edge-control: ${tint(D, 16)};
  --raise: 0 1px 1px ${tint(D, 4)}, 0 1px 3px ${tint(D, 6)};
  --lift: 0 0 0 1px var(--edge), var(--raise);
  --raise-fill: 0 1px 1px ${tint(D, 10)};
  /* The release colours: the live site at the base hue, ten more turned round the wheel from it. */
  ${wheel(false)}
  --rel: var(--rel-green); --rel-ink: var(--rel-green-ink);
  --mark: ${MARK}; --mark-shape: ${SHAPE};
  --rel-gray: oklch(0.493 0 0);
  --motion-micro: 120ms ease-out;
  --motion-overlay: 200ms ease-out;
  --motion-pop: 160ms cubic-bezier(0.2, 0, 0, 1);
  --scrim: ${tint(D, 24)};
  --ring-on-site: 0 0 0 2px var(--paper), 0 0 0 4px var(--accent);
  --safe-bottom: max(16px, calc(env(safe-area-inset-bottom, 0px) + 8px));
  --z: 2147483000;
  /* A person's colour is theirs, not the theme's. */
  --peer-1: #2563eb; --peer-1-ink: #fff;
  --peer-2: #db2777; --peer-2-ink: #fff;
  --peer-3: #059669; --peer-3-ink: #1d1c1a;
  --peer-4: #d97706; --peer-4-ink: #1d1c1a;
  --peer-5: #7c3aed; --peer-5-ink: #fff;
  --peer-6: #0891b2; --peer-6-ink: #1d1c1a;
  --peer-7: #dc2626; --peer-7-ink: #fff;
  --peer-8: #65a30d; --peer-8-ink: #1d1c1a;
  /* An agent, whatever it is named: its release's tones, the release name's ink behind the tint. */
  --peer-agent: color-mix(in oklab, var(--rel) 55%, var(--ink)); --peer-agent-ink: color-mix(in oklab, var(--rel) 13%, var(--paper));`);
  const dark = zoomed(`
    color-scheme: dark;
    --paper: ${D};
    --ink: ${L};
    --muted: ${mix(L, 69.5, D)};
    --faint: ${mix(L, 58.7, D)};
    --rule-c: ${mix(L, 8.6, D)};
    --surface: ${mix(L, 6.9, D)};
    --shell: ${mix(L, 4.7, D)};
    --field: rgba(0, 0, 0, 0.2);
    --well: rgba(0, 0, 0, 0.22);
    --accent: ${L};
    --accent-ink: ${D};
    --accent-soft: ${tint(L, 12)};
    --warm: ${mix("var(--warn)", 36, L)};
    --mention: ${tint("var(--warm)", 15)};
    --scroll: ${tint("var(--warm)", 19)}; --scroll-hover: ${tint("var(--warm)", 34)};
    --ok: #4bbd8b; --ok-ink: #10201a;
    --warn: #d29a55;
    --danger: #e4776b; --danger-ink: #1d1c1a;
    --ok-soft: ${tint("var(--ok)", 14)};
    --danger-soft: ${tint("var(--danger)", 14)};
    --shadow-overlay: 0 8px 24px rgba(0, 0, 0, 0.5);
    --scrim: rgba(0, 0, 0, 0.45);
    --hud-line: ${mix(L, 11.1, D)};
    --hud-active: ${mix(L, 8.6, D)};
    --shade: #000;
    --hud-shadow: 0 12px 40px rgba(0, 0, 0, 0.55), 0 1px 2px rgba(0, 0, 0, 0.4);
    --edge: ${tint(L, 6)};
    --edge-control: ${tint(L, 14)};
    --raise: 0 1px 2px rgba(0, 0, 0, 0.45);
    --raise-fill: 0 1px 1px rgba(0, 0, 0, 0.3);
    ${wheel(true)}
    --rel-gray: oklch(0.715 0 0);`);
  return `${sel} { ${base}
${light}
}
@media (prefers-color-scheme: dark) {
  ${sel} {${dark}
  }
}
@media (prefers-contrast: more) {
  ${sel} { --muted: ${mix(D, 75.8, L)}; --faint: ${mix(D, 65.1, L)}; --rule-c: ${mix(D, 14, L)}; --hud-line: ${mix(D, 14, L)}; --edge: ${tint(D, 22)}; --edge-control: ${tint(D, 32)}; --ok-soft: ${tint("var(--ok)", 18)}; --danger-soft: ${tint("var(--danger)", 18)}; }
}
@media (prefers-contrast: more) and (prefers-color-scheme: dark) {
  ${sel} { --muted: ${mix(L, 83.1, D)}; --faint: ${mix(L, 69.5, D)}; --rule-c: ${mix(L, 24.2, D)}; --hud-line: ${mix(L, 24.2, D)}; --edge: ${tint(L, 22)}; --edge-control: ${tint(L, 30)}; }
}
`;
}

/** A stylesheet with its colour scheme fixed, for a theme that sets one. */
export function withScheme(css: string, scheme: string | undefined): string {
  if (scheme !== "light" && scheme !== "dark") return css;
  return css.replace(/\(prefers-color-scheme:\s*dark\)/g, scheme === "dark" ? "(min-width: 0px)" : "(max-width: 0px)");
}
