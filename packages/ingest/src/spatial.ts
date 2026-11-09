/**
 * Spatial analysis over extracted coordinates. Distances are measured, clusters are
 * proximity groupings, and neither is a relationship: the overview is explicit that
 * visual alignment never counts as evidence.
 */

export type Located = { id: string; lat: number; lon: number };

export type SpatialCluster<T extends Located> = {
  id: string;
  centroid: { lat: number; lon: number };
  members: T[];
  /** Largest member-to-centroid distance in km. */
  radiusKm: number;
};

export type MeasuredPair<T extends Located> = { a: T; b: T; km: number };

const EARTH_RADIUS_KM = 6371.0088;

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Greedy agglomeration: a point joins the first cluster whose centroid is within radiusKm. */
export function clusterPoints<T extends Located>(points: T[], radiusKm: number): SpatialCluster<T>[] {
  const clusters: SpatialCluster<T>[] = [];
  for (const point of points) {
    const home = clusters.find((cluster) => distanceKm(cluster.centroid, point) <= radiusKm);
    if (home) {
      home.members.push(point);
      home.centroid = centroidOf(home.members);
      home.radiusKm = Math.max(...home.members.map((member) => distanceKm(home.centroid, member)));
      continue;
    }
    clusters.push({ id: `cluster-${clusters.length + 1}`, centroid: { lat: point.lat, lon: point.lon }, members: [point], radiusKm: 0 });
  }
  return clusters.sort((a, b) => b.members.length - a.members.length);
}

export function centroidOf(points: { lat: number; lon: number }[]): { lat: number; lon: number } {
  if (points.length === 0) return { lat: 0, lon: 0 };
  return {
    lat: points.reduce((sum, point) => sum + point.lat, 0) / points.length,
    lon: points.reduce((sum, point) => sum + point.lon, 0) / points.length,
  };
}

/** Every distinct pair, nearest first, capped so the panel stays readable. */
export function measuredPairs<T extends Located>(points: T[], limit = 12): MeasuredPair<T>[] {
  const pairs: MeasuredPair<T>[] = [];
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const a = points[i]!;
      const b = points[j]!;
      pairs.push({ a, b, km: distanceKm(a, b) });
    }
  }
  return pairs.sort((x, y) => x.km - y.km).slice(0, limit);
}

export function formatKm(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 100) return `${km.toFixed(1)} km`;
  return `${Math.round(km).toLocaleString("en-US")} km`;
}
