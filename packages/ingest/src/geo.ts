export type GeoPoint = {
  lat: number;
  lon: number;
  raw: string;
  label: string;
  start: number;
};

export function extractGeoPoints(text: string): GeoPoint[] {
  const found: GeoPoint[] = [];
  for (const match of text.matchAll(/\b(-?\d{1,2}\.\d{3,})\s*[,]\s*(-?\d{1,3}\.\d{3,})\b/g)) {
    const lat = Number(match[1]);
    const lon = Number(match[2]);
    if (!validLatLon(lat, lon)) continue;
    found.push({
      lat,
      lon,
      raw: match[0],
      label: `${lat}, ${lon}`,
      start: match.index ?? 0,
    });
  }
  for (const match of text.matchAll(/\b(\d{1,2})°\s*(\d{1,2})['′]\s*(\d{1,2}(?:\.\d+)?)["″]?\s*([NS])\s+(\d{1,3})°\s*(\d{1,2})['′]\s*(\d{1,2}(?:\.\d+)?)["″]?\s*([EW])\b/gi)) {
    const lat = dmsToDecimal(Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? "N");
    const lon = dmsToDecimal(Number(match[5]), Number(match[6]), Number(match[7]), match[8] ?? "E");
    if (!validLatLon(lat, lon)) continue;
    found.push({ lat, lon, raw: match[0], label: match[0], start: match.index ?? 0 });
  }
  return dedupePoints(found);
}

function dmsToDecimal(deg: number, min: number, sec: number, hemisphere: string): number {
  let value = deg + min / 60 + sec / 3600;
  const h = hemisphere.toUpperCase();
  if (h === "S" || h === "W") value *= -1;
  return value;
}

function validLatLon(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

function dedupePoints(items: GeoPoint[]): GeoPoint[] {
  const seen = new Set<string>();
  const out: GeoPoint[] = [];
  for (const item of items) {
    const key = `${item.lat.toFixed(4)}:${item.lon.toFixed(4)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
