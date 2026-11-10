import type { Dossier, SearchFilter, SearchHit } from "@rabbit-hole/evidence";
import { distanceKm, extractDateMentions, extractGeoPoints } from "@rabbit-hole/ingest";

/**
 * Structured discovery: keyword/semantic retrieval constrained by time, place, and the graph.
 * Constraints only ever narrow. A hit that cannot be judged against a constraint (no date in
 * it, no coordinates) is excluded and counted, never silently passed, so "before 1980" means
 * "dated before 1980", not "not known to be after".
 */
export type DiscoveryQuery = {
  q: string;
  kind?: "claim" | "entity" | "artifact" | undefined;
  status?: string | undefined;
  semantic?: boolean | undefined;
  /** ISO date or year; a hit passes when one of its dates is on or before this. */
  before?: string | undefined;
  /** ISO date or year; a hit passes when one of its dates is on or after this. */
  after?: string | undefined;
  /** Entity names (or ids); every one must be mentioned by the hit. */
  entities?: string[] | undefined;
  near?: { lat: number; lon: number; km: number } | undefined;
  /** Claims whose epistemic status stops at one documented source. */
  secondaryOnly?: boolean | undefined;
};

export type DiscoveryHit = SearchHit & {
  /** Dates read from the hit's text and its artifact's valid time; null when the constraint was not asked. */
  dates: string[] | null;
  /** Nearest extracted point to the `near` centre in km; null when the constraint was not asked. */
  distanceKm: number | null;
  /** Entity names the hit was required to carry and did. */
  via: string[];
};

export type DiscoveryResult = {
  query: DiscoveryQuery;
  /** Human-readable constraints applied, in order. */
  applied: string[];
  hits: DiscoveryHit[];
  excluded: { undated: number; outsideWindow: number; unlocated: number; outsideRadius: number; offEntity: number; notSecondary: number };
  /** Entities named in the query that the dossier does not hold. */
  unknownEntities: string[];
};

/**
 * Reads a free-form command into a query. Understood modifiers, anywhere in the text:
 * `before 1980` / `before:1980-06`, `after 1950`, `between 1950 and 1980`, `with "Harbor Station"` / `with:Harbor`,
 * `between A and B` (two entities), `near 40.71,-74.00 within 50km` / `near:40.71,-74.00 km:50`,
 * `secondary` / `secondary only`, `status:contested`, `kind:entity`, `semantic`. What remains is the keyword query.
 */
export function parseDiscovery(text: string): DiscoveryQuery {
  let rest = ` ${text.trim()} `;
  const query: DiscoveryQuery = { q: "" };
  const take = (pattern: RegExp, onMatch: (match: RegExpMatchArray) => void) => {
    const match = rest.match(pattern);
    if (!match) return false;
    onMatch(match);
    rest = rest.replace(pattern, " ");
    return true;
  };

  take(/\bbetween\s+((?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)\s+and\s+((?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)\b/i, (match) => {
    query.after = match[1];
    query.before = match[2];
  });
  take(/\bbefore[:\s]\s*((?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)\b/i, (match) => {
    query.before = match[1];
  });
  take(/\bafter[:\s]\s*((?:19|20)\d{2}(?:-\d{2}(?:-\d{2})?)?)\b/i, (match) => {
    query.after = match[1];
  });
  take(/\bnear[:\s]\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)(?:\s+within\s+(\d+(?:\.\d+)?)\s*km|\s+km[:\s]\s*(\d+(?:\.\d+)?))?/i, (match) => {
    const km = Number(match[3] ?? match[4] ?? "25");
    query.near = { lat: Number(match[1]), lon: Number(match[2]), km: Number.isFinite(km) && km > 0 ? km : 25 };
  });
  const entities: string[] = [];
  take(/\b(?:relationships?|links?|connections?)\s+between\s+(.+?)\s+and\s+(.+?)(?=\s+(?:before|after|near|with|secondary|status:|kind:)\b|\s*$)/i, (match) => {
    entities.push(match[1]!.trim(), match[2]!.trim());
  });
  while (take(/\bwith[:\s]\s*(?:"([^"]+)"|'([^']+)'|(\S+))/i, (match) => entities.push((match[1] ?? match[2] ?? match[3] ?? "").trim()))) {
    // every `with` adds a required entity
  }
  if (entities.length > 0) query.entities = entities.map((item) => item.replace(/^"|"$/g, "")).filter(Boolean);
  if (take(/\bsecondary(?:\s+only)?\b/i, () => undefined)) query.secondaryOnly = true;
  take(/\bstatus:(\S+)/i, (match) => {
    query.status = match[1];
  });
  take(/\bkind:(claim|entity|artifact)\b/i, (match) => {
    query.kind = match[1]!.toLowerCase() as DiscoveryQuery["kind"];
  });
  if (take(/\bsemantic\b/i, () => undefined)) query.semantic = true;
  query.q = rest.replace(/\s+/g, " ").trim();
  return query;
}

export function discover(dossier: Dossier, query: DiscoveryQuery, search: (q: string, filter: SearchFilter) => SearchHit[]): DiscoveryResult {
  const constrained = Boolean(query.before || query.after || query.entities?.length || query.near || query.secondaryOnly);
  const filter: SearchFilter = {};
  if (query.kind) filter.kind = query.kind;
  else if (!query.q && constrained) filter.kind = "claim";
  if (query.status) filter.status = query.status;
  if (query.secondaryOnly) {
    filter.kind = "claim";
    filter.status = "source_documented";
  }
  if (query.semantic) filter.semantic = true;
  const raw = search(query.q, filter);

  const applied: string[] = [];
  const excluded = { undated: 0, outsideWindow: 0, unlocated: 0, outsideRadius: 0, offEntity: 0, notSecondary: 0 };
  const claims = new Map(dossier.claims.map((claim) => [claim.id, claim]));
  const artifacts = new Map(dossier.artifacts.map((artifact) => [artifact.id, artifact]));
  const entities = new Map(dossier.entities.map((entity) => [entity.id, entity]));

  const wanted: { name: string; ids: Set<string> }[] = [];
  const unknownEntities: string[] = [];
  for (const needle of query.entities ?? []) {
    const lower = needle.toLowerCase();
    const matches = dossier.entities.filter((entity) => entity.id === needle || entity.name.toLowerCase() === lower || entity.name.toLowerCase().includes(lower));
    if (matches.length === 0) unknownEntities.push(needle);
    wanted.push({ name: matches[0]?.name ?? needle, ids: new Set(matches.map((entity) => entity.id)) });
  }

  const beforeKey = query.before ? padDate(query.before, "end") : null;
  const afterKey = query.after ? padDate(query.after, "start") : null;
  if (afterKey && beforeKey) applied.push(`dated between ${query.after} and ${query.before}`);
  else if (beforeKey) applied.push(`dated on or before ${query.before}`);
  else if (afterKey) applied.push(`dated on or after ${query.after}`);
  if (wanted.length > 0) applied.push(`mentioning ${wanted.map((item) => `“${item.name}”`).join(" and ")}`);
  if (query.near) applied.push(`within ${query.near.km} km of ${query.near.lat}, ${query.near.lon}`);
  if (query.secondaryOnly) applied.push("claims that stop at a single documented source");

  const textOf = (hit: SearchHit): string => {
    if (hit.kind === "claim") return claims.get(hit.id)?.text ?? hit.label;
    if (hit.kind === "artifact") return artifacts.get(hit.id)?.text ?? hit.label;
    return entities.get(hit.id)?.name ?? hit.label;
  };

  const hits: DiscoveryHit[] = [];
  for (const hit of raw) {
    const text = textOf(hit);
    let dates: string[] | null = null;
    if (beforeKey || afterKey) {
      const found = extractDateMentions(text).map((mention) => mention.sortKey);
      const claim = hit.kind === "claim" ? claims.get(hit.id) : undefined;
      const artifact = artifacts.get(hit.kind === "artifact" ? hit.id : (claim?.artifactId ?? hit.artifactId ?? ""));
      if (claim?.validFrom) found.push(claim.validFrom.slice(0, 10));
      else if (artifact?.validFrom) found.push(artifact.validFrom.slice(0, 10));
      dates = [...new Set(found)].sort();
      if (dates.length === 0) {
        excluded.undated += 1;
        continue;
      }
      const inside = dates.some((date) => (!beforeKey || date <= beforeKey) && (!afterKey || date >= afterKey));
      if (!inside) {
        excluded.outsideWindow += 1;
        continue;
      }
    }

    const via: string[] = [];
    if (wanted.length > 0) {
      const claim = hit.kind === "claim" ? claims.get(hit.id) : undefined;
      const lower = text.toLowerCase();
      let carries = true;
      for (const item of wanted) {
        const linked = claim ? claim.entityIds.some((id) => item.ids.has(id)) : hit.kind === "entity" && item.ids.has(hit.id);
        const named = [...item.ids].some((id) => lower.includes((entities.get(id)?.name ?? "").toLowerCase())) || lower.includes(item.name.toLowerCase());
        if (linked || named) via.push(item.name);
        else carries = false;
      }
      if (!carries) {
        excluded.offEntity += 1;
        continue;
      }
    }

    let distance: number | null = null;
    if (query.near) {
      const points = extractGeoPoints(text);
      if (points.length === 0) {
        excluded.unlocated += 1;
        continue;
      }
      distance = Math.min(...points.map((point) => distanceKm(point, query.near!)));
      if (distance > query.near.km) {
        excluded.outsideRadius += 1;
        continue;
      }
      distance = Math.round(distance * 10) / 10;
    }
    hits.push({ ...hit, dates, distanceKm: distance, via });
  }
  return { query, applied, hits, excluded, unknownEntities };
}

/** "1980" → 1980-12-31 for an upper bound, 1980-01-01 for a lower one; "1980-06" likewise by month. */
function padDate(value: string, edge: "start" | "end"): string {
  const [y, m, d] = value.split("-");
  if (d) return value;
  if (m) return edge === "start" ? `${y}-${m}-01` : `${y}-${m}-31`;
  return edge === "start" ? `${y}-01-01` : `${y}-12-31`;
}
