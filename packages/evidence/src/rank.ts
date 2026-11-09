/**
 * Hybrid retrieval over the fold: BM25 on stemmed tokens for lexical recall,
 * character trigrams for cross-vocabulary resemblance, and an explicit match
 * grade so a semantic neighbour is never dressed up as a verified hit.
 */

export type MatchGrade = "exact" | "lexical" | "semantic";

export type RankedDocument<T> = {
  item: T;
  score: number;
  match: MatchGrade;
  /** Query terms that landed in the document (stemmed). */
  matched: string[];
};

export type Ranker<T> = {
  query: (text: string, options?: { semantic?: boolean; limit?: number }) => RankedDocument<T>[];
  size: number;
};

const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "at", "by", "for", "with", "is", "was", "were", "are",
  "be", "been", "it", "its", "as", "that", "this", "these", "those", "from", "into", "than", "then", "but",
]);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2 && !STOP.has(token))
    .map(stem);
}

/** Suffix stripping that is good enough for English evidence prose without a dictionary. */
export function stem(token: string): string {
  if (token.length <= 4) return token;
  const rules: [suffix: string, replacement: string][] = [
    ["ization", "ize"], ["ations", "ate"], ["ingly", ""], ["edly", ""], ["ness", ""], ["ment", ""], ["ions", "ion"],
    ["ings", ""], ["ies", "y"], ["ied", "y"], ["ing", ""], ["ed", ""], ["ly", ""], ["es", ""], ["s", ""],
  ];
  for (const [suffix, replacement] of rules) {
    if (!token.endsWith(suffix)) continue;
    const root = token.slice(0, token.length - suffix.length);
    if (root.length < 3) continue;
    if (suffix === "s" && (root.endsWith("s") || root.endsWith("u"))) return token;
    return `${root}${replacement}`;
  }
  return token;
}

export function trigrams(text: string): Set<string> {
  const flat = ` ${text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const grams = new Set<string>();
  for (let i = 0; i + 3 <= flat.length; i += 1) grams.add(flat.slice(i, i + 3));
  return grams;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/** Share of query trigrams found anywhere in the document: tolerant of long documents. */
function coverage(query: Set<string>, doc: Set<string>): number {
  if (query.size === 0) return 0;
  let shared = 0;
  for (const gram of query) if (doc.has(gram)) shared += 1;
  return shared / query.size;
}

const K1 = 1.4;
const B = 0.75;

export function buildRanker<T>(items: T[], textOf: (item: T) => string): Ranker<T> {
  const docs = items.map((item) => {
    const text = textOf(item);
    const tokens = tokenize(text);
    const tf = new Map<string, number>();
    for (const token of tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
    return { item, text: text.toLowerCase(), tokens, tf, grams: trigrams(text) };
  });
  const df = new Map<string, number>();
  for (const doc of docs) for (const term of doc.tf.keys()) df.set(term, (df.get(term) ?? 0) + 1);
  const n = docs.length;
  const avgdl = n ? docs.reduce((sum, doc) => sum + doc.tokens.length, 0) / n : 0;
  const idf = (term: string) => {
    const d = df.get(term) ?? 0;
    return Math.log(1 + (n - d + 0.5) / (d + 0.5));
  };

  return {
    size: n,
    query(text, options) {
      const needle = text.trim().toLowerCase();
      if (!needle) return [];
      const terms = [...new Set(tokenize(needle))];
      const queryGrams = trigrams(needle);
      const semantic = options?.semantic === true;
      const limit = options?.limit ?? 60;
      const ranked: RankedDocument<T>[] = [];

      for (const doc of docs) {
        const matched: string[] = [];
        let bm25 = 0;
        for (const term of terms) {
          const freq = doc.tf.get(term) ?? 0;
          if (!freq) continue;
          matched.push(term);
          const norm = freq * (K1 + 1);
          const denom = freq + K1 * (1 - B + (B * doc.tokens.length) / (avgdl || 1));
          bm25 += idf(term) * (norm / denom);
        }
        const exact = doc.text.includes(needle);
        const lexical = terms.length > 0 && matched.length === terms.length;
        const resemblance = Math.max(jaccard(queryGrams, doc.grams), coverage(queryGrams, doc.grams) * 0.6);

        let match: MatchGrade | null = null;
        if (exact) match = "exact";
        else if (lexical) match = "lexical";
        else if (matched.length > 0 || (semantic && resemblance >= 0.34)) match = "semantic";
        if (!match) continue;
        if (match === "semantic" && !semantic && matched.length < Math.ceil(terms.length / 2)) continue;

        const score =
          (exact ? 3 : 0) + (lexical ? 1.5 : 0) + bm25 + resemblance * 2 + (matched.length / Math.max(1, terms.length));
        ranked.push({ item: doc.item, score: Number(score.toFixed(4)), match, matched });
      }

      ranked.sort((a, b) => b.score - a.score);
      return ranked.slice(0, limit);
    },
  };
}
