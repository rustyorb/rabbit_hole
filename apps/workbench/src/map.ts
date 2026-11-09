import { clusterPoints, extractDateMentions, extractGeoPoints, measuredPairs } from "@rabbit-hole/ingest";
import type { Dossier } from "./types";

export type MapPoint = {
  id: string;
  lat: number;
  lon: number;
  label: string;
  sourceKind: "artifact" | "claim";
  sourceId: string;
  sourceLabel: string;
  /** ISO day the point's source is dated to, if the ledger or the text says so. */
  when: string | null;
  /** Year-only or undated sources are time-uncertain. */
  whenUncertain: boolean;
};

export function buildMapPoints(dossier: Dossier): MapPoint[] {
  const points: MapPoint[] = [];
  for (const artifact of dossier.artifacts) {
    if (!artifact.text) continue;
    const mentions = extractDateMentions(artifact.text);
    for (const geo of extractGeoPoints(artifact.text)) {
      points.push({
        id: `a-${artifact.id}-${geo.start}`,
        lat: geo.lat,
        lon: geo.lon,
        label: geo.label,
        sourceKind: "artifact",
        sourceId: artifact.id,
        sourceLabel: artifact.title,
        ...whenOf(artifact.validFrom, mentions, geo.start),
      });
    }
  }
  for (const claim of dossier.claims) {
    const mentions = extractDateMentions(claim.text);
    for (const geo of extractGeoPoints(claim.text)) {
      points.push({
        id: `c-${claim.id}-${geo.start}`,
        lat: geo.lat,
        lon: geo.lon,
        label: geo.label,
        sourceKind: "claim",
        sourceId: claim.id,
        sourceLabel: claim.text,
        ...whenOf(claim.validFrom, mentions, geo.start),
      });
    }
  }
  return points;
}

/** A point takes the ledger's valid time if set, else the date mention nearest to it in the text. */
function whenOf(
  validFrom: string | null,
  mentions: ReturnType<typeof extractDateMentions>,
  position: number,
): { when: string | null; whenUncertain: boolean } {
  if (validFrom) return { when: validFrom.slice(0, 10), whenUncertain: false };
  let nearest: (typeof mentions)[number] | null = null;
  for (const mention of mentions) {
    if (!nearest || Math.abs(mention.start - position) < Math.abs(nearest.start - position)) nearest = mention;
  }
  if (!nearest) return { when: null, whenUncertain: true };
  return { when: nearest.sortKey, whenUncertain: nearest.precision === "year" };
}

export function filterByYears(points: MapPoint[], fromYear: number | null, toYear: number | null, includeUndated: boolean): MapPoint[] {
  return points.filter((point) => {
    if (!point.when) return includeUndated;
    const year = Number(point.when.slice(0, 4));
    if (fromYear !== null && year < fromYear) return false;
    if (toYear !== null && year > toYear) return false;
    return true;
  });
}

export type MapAnalysis = {
  clusters: ReturnType<typeof clusterPoints<MapPoint>>;
  pairs: ReturnType<typeof measuredPairs<MapPoint>>;
};

export function analyzeMap(points: MapPoint[], clusterRadiusKm: number): MapAnalysis {
  return { clusters: clusterPoints(points, clusterRadiusKm), pairs: measuredPairs(points, 10) };
}

export type Projected<T> = T & { x: number; y: number };

export type Frame = { minLat: number; maxLat: number; minLon: number; maxLon: number; width: number; height: number; pad: number };

export function frameFor(points: { lat: number; lon: number }[], width: number, height: number): Frame {
  const pad = 28;
  if (points.length === 0) return { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180, width, height, pad };
  const lats = points.map((point) => point.lat);
  const lons = points.map((point) => point.lon);
  let minLat = Math.min(...lats);
  let maxLat = Math.max(...lats);
  let minLon = Math.min(...lons);
  let maxLon = Math.max(...lons);
  // A single point or a tight cluster still needs a readable frame.
  if (maxLat - minLat < 0.5) { minLat -= 0.25; maxLat += 0.25; }
  if (maxLon - minLon < 0.5) { minLon -= 0.25; maxLon += 0.25; }
  return { minLat, maxLat, minLon, maxLon, width, height, pad };
}

export function projectPoint<T extends { lat: number; lon: number }>(point: T, frame: Frame): Projected<T> {
  const { minLat, maxLat, minLon, maxLon, width, height, pad } = frame;
  const x = pad + ((point.lon - minLon) / Math.max(maxLon - minLon, 0.0001)) * (width - pad * 2);
  const y = pad + (1 - (point.lat - minLat) / Math.max(maxLat - minLat, 0.0001)) * (height - pad * 2);
  return { ...point, x, y };
}

export function projectToCanvas(points: MapPoint[], width: number, height: number): Projected<MapPoint>[] {
  if (points.length === 0) return [];
  const frame = frameFor(points, width, height);
  return points.map((point) => projectPoint(point, frame));
}

/** Graticule ticks at a round step that yields 3–6 lines per axis. */
export function graticule(frame: Frame): { lats: number[]; lons: number[] } {
  const step = (span: number) => {
    for (const candidate of [0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 45]) if (span / candidate <= 6) return candidate;
    return 60;
  };
  const latStep = step(frame.maxLat - frame.minLat);
  const lonStep = step(frame.maxLon - frame.minLon);
  const lats: number[] = [];
  const lons: number[] = [];
  for (let lat = Math.ceil(frame.minLat / latStep) * latStep; lat <= frame.maxLat; lat += latStep) lats.push(Number(lat.toFixed(4)));
  for (let lon = Math.ceil(frame.minLon / lonStep) * lonStep; lon <= frame.maxLon; lon += lonStep) lons.push(Number(lon.toFixed(4)));
  return { lats, lons };
}
