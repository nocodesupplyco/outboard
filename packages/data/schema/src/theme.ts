import { z } from "zod";

/**
 * The theme: the corpus's values for the variables its paired
 * design system declares — a colour, a font, a size — kept at
 * `design/theme.json` and edited from the app's Design tab without
 * touching the site's code. What a variable means is the pairing's
 * (grids, spacing, colour and style are not corpus concerns);
 * what the corpus keeps is a value per name, the brand's. A site emits
 * them as custom properties on `:root` over its stylesheet's defaults;
 * swapping the design system drops the theme, as it drops the layouts.
 */

/** A variable's name as the pairing declares it, without the `--`. */
export const THEME_VAR_NAME = /^[a-z][a-z0-9-]*$/;

/** A value is one CSS token or a number: nothing that could close a declaration or a block. */
export const ThemeValueSchema = z.union([z.string().min(1).max(200).regex(/^[^;{}<>]*$/, "a value is one CSS value: no ; { } < >"), z.number().finite()]);
export type ThemeValue = z.infer<typeof ThemeValueSchema>;

export const ThemeDocSchema = z.strictObject({
  $schema: z.literal("corpus/theme/v0.1"),
  vars: z.record(z.string().regex(THEME_VAR_NAME, "a variable name is lowercase letters, digits and dashes, without the --"), ThemeValueSchema),
});
export type ThemeDoc = z.infer<typeof ThemeDocSchema>;

export const EMPTY_THEME: ThemeDoc = { $schema: "corpus/theme/v0.1", vars: {} };

/** The theme as a stylesheet: one rule on `:root`, empty when nothing is set. */
export function themeCss(theme: ThemeDoc | null | undefined, selector = ":root"): string {
  const entries = Object.entries(theme?.vars ?? {}).filter(([name, value]) => THEME_VAR_NAME.test(name) && ThemeValueSchema.safeParse(value).success);
  if (entries.length === 0) return "";
  return `${selector}{${entries.map(([name, value]) => `--${name}:${String(value)}`).join(";")}}`;
}

// ---- what a pairing declares ------------------------------------------

/** How a variable is edited: a colour picker, a number, a length with a unit, a font stack, free text. */
export type ThemeKind = "color" | "number" | "length" | "font" | "text";

export interface ThemeVariable {
  /** The custom property's name without the `--`. */
  name: string;
  label: string;
  kind: ThemeKind;
  /** What the stylesheet has when the theme says nothing. */
  default: ThemeValue;
  /** For a number: what the stylesheet multiplies it by ("rem"), as a hint beside the input. */
  unit?: string;
  note?: string;
}

export interface ThemeGroup {
  id: string;
  label: string;
  note?: string;
  variables: ThemeVariable[];
  /** Groups within the group — the type styles under Type. */
  groups?: ThemeGroup[];
}

/** What a site tells the editor about its theme when its page mounts (outboard:ready). */
export interface ThemeDeclaration {
  groups: ThemeGroup[];
  /** A page of the site that shows the parts — the type, the buttons, the cards — for editing against. */
  styles?: string;
}

/** Every variable in a declaration, depth first. */
export function themeVariables(groups: ThemeGroup[]): ThemeVariable[] {
  return groups.flatMap((g) => [...g.variables, ...themeVariables(g.groups ?? [])]);
}
