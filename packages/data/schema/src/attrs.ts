import type { AttrValue } from "./content.js";

/**
 * Attribute values as typed: the one rule for reading a value a
 * person wrote — on an item's attrs line in the editor, in a cell of a
 * pipe table, in a cell of an imported HTML table. `@claim.x` cites a
 * claim; a bare number is a number; `true` / `false` are booleans;
 * everything else is the text as written.
 */
export const CLAIM_REF = /^@(claim\.[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*)$/;

export function parseAttrValue(raw: string): AttrValue {
  const text = raw.trim();
  const ref = CLAIM_REF.exec(text);
  if (ref) return { claimRef: ref[1]! };
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  if (text === "true") return true;
  if (text === "false") return false;
  return text;
}

/** A cell of a table read as an attribute value: empty and "—" are an
 *  absent attribute, the rest is `parseAttrValue`. */
export function cellValue(text: string): AttrValue | undefined {
  const trimmed = text.trim();
  return trimmed === "" || trimmed === "—" || trimmed === "–" ? undefined : parseAttrValue(trimmed);
}

export interface TableItem {
  title?: string;
  attrs?: Record<string, AttrValue>;
}

/**
 * A table read as items with attributes — the transposition
 * shown on the fixture's comparison table: the header's cells after the
 * first are the items, each row's first cell is an attribute key, and the
 * cell where they meet is that item's value. The first header cell is the
 * row-label column's placeholder and disappears; a row with no label, or
 * an absent cell, adds nothing.
 */
export function itemsFromTable(columns: readonly string[], rows: readonly { label: string; cells: readonly (AttrValue | undefined)[] }[]): TableItem[] {
  return columns.slice(1).map((column, i) => {
    const title = column.trim();
    const attrs: Record<string, AttrValue> = {};
    for (const row of rows) {
      const key = row.label.trim();
      const value = row.cells[i];
      if (key !== "" && value !== undefined) attrs[key] = value;
    }
    return { ...(title !== "" ? { title } : {}), ...(Object.keys(attrs).length > 0 ? { attrs } : {}) };
  });
}
