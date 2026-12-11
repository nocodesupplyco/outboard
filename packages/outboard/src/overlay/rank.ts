// Matching a typed query against titled things (pages, content, releases):
// the search panel and the page picker in a button's bar rank the same way.

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** 3 the title starts with the words, 2 a word in it does, 1 it holds them, 0.5 the id or detail does. */
export function score(item: { title: string; id: string; detail?: string }, q: string): number {
  const needle = fold(q.trim());
  if (!needle) return 1;
  const title = fold(item.title);
  if (title.startsWith(needle)) return 3;
  if (title.split(/[\s—–·|/-]+/).some((w) => w.startsWith(needle))) return 2;
  if (title.includes(needle)) return 1;
  if (fold(item.id).includes(needle) || (item.detail && fold(item.detail).includes(needle))) return 0.5;
  return 0;
}

/** The best `limit` matches, best first; ties keep their order. */
export function ranked<T extends { title: string; id: string; detail?: string }>(items: T[], q: string, limit: number): T[] {
  return items
    .map((item, i) => ({ item, s: score(item, q), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.item);
}
