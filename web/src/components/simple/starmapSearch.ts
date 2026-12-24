/** Token search over POIs and bodies. Built once per system; a query is a single scan. */

export interface SearchDoc<T> {
  item: T;
  name: string;
  typeLabel?: string;
  bodyName?: string;
  systemName?: string;
}

interface SearchEntry<T> {
  item: T;
  /** Tokens, each preceded by a space, so `includes(' word')` is a prefix match. */
  name: string;
  context: string;
}

export type SearchIndex<T> = SearchEntry<T>[];

export function tokenize(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

const haystack = (text: string) => tokenize(text).map((t) => ` ${t}`).join('');

export function buildSearchIndex<T>(docs: Iterable<SearchDoc<T>>): SearchIndex<T> {
  // Sorted here so equal scores come out alphabetically without sorting per query.
  return [...docs]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({
      item: d.item,
      name: haystack(d.name),
      context: haystack(`${d.typeLabel ?? ''} ${d.bodyName ?? ''} ${d.systemName ?? ''}`),
    }));
}

/** Lower is better: any prefix match beats any substring one, then name beats the other fields. */
function wordScore(entry: SearchEntry<unknown>, word: string): number {
  if (entry.name.includes(` ${word}`)) return 0;
  if (entry.context.includes(` ${word}`)) return 1;
  // A substring hit outweighs any number of name-vs-context differences.
  if (entry.name.includes(word)) return 100;
  if (entry.context.includes(word)) return 101;
  return -1;
}

/** Every query word must match. `total` counts all matches, `hits` is capped at `limit`. */
export function searchIndex<T>(
  index: SearchIndex<T>,
  query: string,
  limit: number,
  accept?: (item: T) => boolean,
): { hits: T[]; total: number } {
  const words = tokenize(query);
  if (words.length === 0) return { hits: [], total: 0 };

  const scored: { item: T; score: number }[] = [];
  next: for (const entry of index) {
    if (accept && !accept(entry.item)) continue;
    let score = 0;
    for (const word of words) {
      const s = wordScore(entry, word);
      if (s < 0) continue next;
      score += s;
    }
    scored.push({ item: entry.item, score });
  }
  scored.sort((a, b) => a.score - b.score);
  return { hits: scored.slice(0, limit).map((s) => s.item), total: scored.length };
}
