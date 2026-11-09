import { describe, expect, it } from "vitest";
import { clusterPoints, distanceKm, formatKm, measuredPairs } from "../src/spatial.js";
import { dateDisagreements, findGaps, laneBySource, laneDivergences } from "../src/temporal.js";

describe("spatial analysis", () => {
  const london = { id: "london", lat: 51.5074, lon: -0.1278 };
  const paris = { id: "paris", lat: 48.8566, lon: 2.3522 };
  const westminster = { id: "westminster", lat: 51.4995, lon: -0.1248 };

  it("measures great-circle distance", () => {
    expect(Math.round(distanceKm(london, paris))).toBe(344);
    expect(distanceKm(london, london)).toBe(0);
    expect(formatKm(0.42)).toBe("420 m");
    expect(formatKm(12.345)).toBe("12.3 km");
    expect(formatKm(1234.5)).toBe("1,235 km");
  });

  it("clusters by proximity and never merges distant points", () => {
    const clusters = clusterPoints([london, paris, westminster], 5);
    expect(clusters).toHaveLength(2);
    expect(clusters[0]?.members.map((m) => m.id)).toEqual(["london", "westminster"]);
    expect(clusters[0]!.radiusKm).toBeLessThan(1);
    expect(clusters[1]?.members.map((m) => m.id)).toEqual(["paris"]);
  });

  it("lists measured pairs nearest first", () => {
    const pairs = measuredPairs([london, paris, westminster]);
    expect(pairs).toHaveLength(3);
    expect([pairs[0]!.a.id, pairs[0]!.b.id]).toEqual(["london", "westminster"]);
    expect(pairs[2]!.km).toBeGreaterThan(pairs[1]!.km);
  });
});

describe("temporal analysis", () => {
  const memo = { sourceId: "memo", sourceLabel: "Northline memo" };
  const log = { sourceId: "log", sourceLabel: "Harbor log" };
  const events = [
    { id: "e1", sortKey: "1978-03-12", precision: "day" as const, ...memo },
    { id: "e2", sortKey: "1978-03-14", precision: "day" as const, ...memo },
    { id: "e3", sortKey: "1981-01-01", precision: "year" as const, ...log },
    { id: "e4", sortKey: "1981-06-01", precision: "month" as const, ...log },
  ];

  it("finds silent intervals", () => {
    const gaps = findGaps(events, 365);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toMatchObject({ from: "1978-03-14", to: "1981-01-01", beforeId: "e2", afterId: "e3" });
    expect(gaps[0]!.days).toBe(1024);
  });

  it("lanes each source and reports non-overlapping lanes", () => {
    const lanes = laneBySource(events);
    expect(lanes.map((lane) => lane.sourceId)).toEqual(["memo", "log"]);
    expect(lanes[0]).toMatchObject({ first: "1978-03-12", last: "1978-03-14" });
    const divergences = laneDivergences(lanes);
    expect(divergences).toHaveLength(1);
    expect(divergences[0]!.separationDays).toBe(1024);
  });

  it("surfaces one subject carrying different dates in different sources", () => {
    const dated = [
      { id: "a", sortKey: "1979-01-01", precision: "year" as const, subject: "kite-4 withdrawn", ...memo },
      { id: "b", sortKey: "1981-01-01", precision: "year" as const, subject: "kite-4 withdrawn", ...log },
      { id: "c", sortKey: "1978-03-12", precision: "day" as const, subject: "relay shipped", ...memo },
    ];
    const out = dateDisagreements(dated);
    expect(out).toHaveLength(1);
    expect(out[0]!.subject).toBe("kite-4 withdrawn");
    expect(out[0]!.dates.map((d) => d.sortKey)).toEqual(["1979-01-01", "1981-01-01"]);
  });
});
