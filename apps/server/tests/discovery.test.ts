import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { extractText } from "@rabbit-hole/ingest";
import { createApp } from "../src/app.js";
import { parseDiscovery, type DiscoveryResult } from "../src/discovery.js";

const open: EvidenceStore[] = [];
afterEach(() => {
  for (const store of open) store.close();
  open.length = 0;
});

function seed() {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-discover-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  open.push(store);
  const investigation = store.openInvestigation("Discovery");
  const file = (title: string, text: string, validFrom: string | null = null) =>
    store.ingestDocument({ investigationId: investigation.id, title, mediaType: "text/plain", filename: null, bytes: Buffer.from(text), text, validFrom, extraction: extractText(text) });
  file("Northline memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978. Harbor Station sits at 40.7128, -74.0060 on the river.");
  file("Harbor audit", "Harbor Station received a second relay from Northline Instruments in 1985. The audit was filed by Mara Voss.");
  file("Undated note", "Mara Voss once mentioned Northline Instruments and the relay without giving a year.");
  file("Far station", "Westfield Depot at 34.0522, -118.2437 took delivery of a relay in 1978.");
  return { store, app: createApp(store), investigationId: investigation.id };
}

describe("parseDiscovery", () => {
  test("reads temporal, entity, geographic, and status modifiers out of a free-form command", () => {
    expect(parseDiscovery("relay shipments before 1980")).toEqual({ q: "relay shipments", before: "1980" });
    expect(parseDiscovery("relay between 1950 and 1980-06")).toEqual({ q: "relay", after: "1950", before: "1980-06" });
    expect(parseDiscovery("relationships between Northline Instruments and Harbor Station before 1980")).toEqual({
      q: "",
      before: "1980",
      entities: ["Northline Instruments", "Harbor Station"],
    });
    expect(parseDiscovery('relay with "Mara Voss" near 40.71,-74.0 within 50km')).toEqual({ q: "relay", entities: ["Mara Voss"], near: { lat: 40.71, lon: -74, km: 50 } });
    expect(parseDiscovery("near:34.05,-118.24 km:10 depot")).toEqual({ q: "depot", near: { lat: 34.05, lon: -118.24, km: 10 } });
    expect(parseDiscovery("secondary only relay")).toEqual({ q: "relay", secondaryOnly: true });
    expect(parseDiscovery("status:contested kind:claim semantic relay")).toEqual({ q: "relay", status: "contested", kind: "claim", semantic: true });
  });
});

describe("discover", () => {
  test("a temporal constraint keeps dated hits in the window and counts the undated and the outside ones", async () => {
    const { app, investigationId } = seed();
    const response = await app.request(`/api/investigations/${investigationId}/discover?text=${encodeURIComponent("relay before 1980")}`);
    expect(response.status).toBe(200);
    const result = (await response.json()) as DiscoveryResult;
    expect(result.applied).toEqual(["dated on or before 1980"]);
    const labels = result.hits.map((hit) => `${hit.kind}:${hit.label.slice(0, 30)}`);
    expect(labels.some((label) => label.includes("Northline Instruments shipped"))).toBe(true);
    expect(labels.some((label) => label.includes("Westfield Depot"))).toBe(true);
    expect(labels.some((label) => label.includes("second relay"))).toBe(false);
    expect(labels.some((label) => label.includes("without giving a year"))).toBe(false);
    expect(result.excluded.undated).toBeGreaterThan(0);
    expect(result.excluded.outsideWindow).toBeGreaterThan(0);
    expect(result.hits.find((hit) => hit.label.includes("Northline Instruments shipped"))?.dates).toEqual(["1978-03-12"]);
  });

  test("a graph constraint requires every named entity on the hit; unknown names are reported, not guessed", async () => {
    const { app, investigationId } = seed();
    const both = (await (await app.request(`/api/investigations/${investigationId}/discover?text=${encodeURIComponent("relationships between Northline Instruments and Harbor Station")}`)).json()) as DiscoveryResult;
    expect(both.applied).toEqual(["mentioning “Northline Instruments” and “Harbor Station”"]);
    expect(both.hits.length).toBeGreaterThan(0);
    for (const hit of both.hits) expect(hit.via.sort()).toEqual(["Harbor Station", "Northline Instruments"]);
    expect(both.hits.some((hit) => hit.label.includes("Mara Voss once mentioned"))).toBe(false);
    expect(both.excluded.offEntity).toBeGreaterThan(0);

    const dated = (await (await app.request(`/api/investigations/${investigationId}/discover?text=${encodeURIComponent("relationships between Northline Instruments and Harbor Station before 1980")}`)).json()) as DiscoveryResult;
    expect(dated.hits.map((hit) => hit.dates)).toEqual([["1978-03-12"]]);

    const unknown = (await (await app.request(`/api/investigations/${investigationId}/discover?text=${encodeURIComponent('relay with "Nobody Here"')}`)).json()) as DiscoveryResult;
    expect(unknown.unknownEntities).toEqual(["Nobody Here"]);
    expect(unknown.hits).toEqual([]);
  });

  test("a geographic constraint measures distance to extracted coordinates and excludes what has none", async () => {
    const { app, investigationId } = seed();
    const result = (await (await app.request(`/api/investigations/${investigationId}/discover?text=${encodeURIComponent("relay near 40.70,-74.00 within 25km")}`)).json()) as DiscoveryResult;
    expect(result.applied).toEqual(["within 25 km of 40.7, -74"]);
    // Only the memo artifact both mentions the relay and carries coordinates near the centre; the
    // Westfield claim and artifact carry coordinates 3,900 km away; every other hit has none.
    expect(result.hits.map((hit) => [hit.kind, hit.label])).toEqual([["artifact", "Northline memo"]]);
    expect(result.hits[0]!.distanceKm).toBeLessThan(3);
    expect(result.excluded.outsideRadius).toBe(2);
    expect(result.excluded.unlocated).toBeGreaterThan(0);

    const station = (await (await app.request(`/api/investigations/${investigationId}/discover?text=${encodeURIComponent("station near 40.70,-74.00 within 25km")}`)).json()) as DiscoveryResult;
    const claim = station.hits.find((hit) => hit.kind === "claim");
    expect(claim?.label).toContain("Harbor Station sits at");
    expect(claim?.distanceKm).toBeLessThan(3);
  });

  test("secondary-only narrows to claims that stop at one documented source, and explicit parameters combine with the text", async () => {
    const { app, investigationId } = seed();
    const result = (await (await app.request(`/api/investigations/${investigationId}/discover?text=relay&secondary=1&after=1980`)).json()) as DiscoveryResult;
    expect(result.query).toMatchObject({ q: "relay", secondaryOnly: true, after: "1980" });
    expect(result.applied).toEqual(["dated on or after 1980", "claims that stop at a single documented source"]);
    expect(result.hits.every((hit) => hit.kind === "claim" && hit.status === "source_documented")).toBe(true);
    expect(result.hits.map((hit) => hit.dates)).toEqual([["1985-01-01"]]);
  });
});
