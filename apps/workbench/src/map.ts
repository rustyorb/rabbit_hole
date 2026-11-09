import { extractGeoPoints } from "@rabbit-hole/ingest";
import type { Dossier } from "./types";

export type MapPoint = {
  id: string;
  lat: number;
  lon: number;
  label: string;
  sourceKind: "artifact" | "claim";
  sourceId: string;
};

export function buildMapPoints(dossier: Dossier): MapPoint[] {
  const points: MapPoint[] = [];
  for (const artifact of dossier.artifacts) {
    if (!artifact.text) continue;
    for (const geo of extractGeoPoints(artifact.text)) {
      points.push({
        id: `a-${artifact.id}-${geo.start}`,
        lat: geo.lat,
        lon: geo.lon,
        label: geo.label,
        sourceKind: "artifact",
        sourceId: artifact.id,
      });
    }
  }
  for (const claim of dossier.claims) {
    for (const geo of extractGeoPoints(claim.text)) {
      points.push({
        id: `c-${claim.id}-${geo.start}`,
        lat: geo.lat,
        lon: geo.lon,
        label: geo.label,
        sourceKind: "claim",
        sourceId: claim.id,
      });
    }
  }
  return points;
}

export function projectToCanvas(points: MapPoint[], width: number, height: number): Array<MapPoint & { x: number; y: number }> {
  if (points.length === 0) return [];
  const lats = points.map((point) => point.lat);
  const lons = points.map((point) => point.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const pad = 24;
  return points.map((point) => {
    const x = pad + ((point.lon - minLon) / Math.max(maxLon - minLon, 0.0001)) * (width - pad * 2);
    const y = pad + (1 - (point.lat - minLat) / Math.max(maxLat - minLat, 0.0001)) * (height - pad * 2);
    return { ...point, x, y };
  });
}
