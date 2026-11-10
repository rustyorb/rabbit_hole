import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { assessCitations, openStore, type EvidenceStore } from "../src/index.js";
import { classifyClaim } from "../src/epistemic.js";

const stores: EvidenceStore[] = [];

function tempStore(now?: () => string): EvidenceStore {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-foundation-"));
  const store = openStore({
    dbPath: path.join(dir, "ledger.sqlite"),
    blobDir: path.join(dir, "blobs"),
    ...(now ? { now } : {}),
  });
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores) store.close();
  stores.length = 0;
});

function drop(store: EvidenceStore, investigationId: string, title: string, text: string) {
  return store.ingestDocument({
    investigationId,
    title,
    mediaType: "text/plain",
    filename: null,
    bytes: Buffer.from(`${title}\n${text}`),
    text,
    validFrom: null,
    extraction: {
      claims: [{ text, start: 0, end: text.length }],
      entities: text.includes("Harbor Station")
        ? [{ text: "Harbor Station", start: text.indexOf("Harbor Station"), end: text.indexOf("Harbor Station") + 14, kind: "name" }]
        : [],
      mentions: text.includes("Harbor Station") ? [{ claimIndex: 0, entityIndex: 0 }] : [],
    },
  });
}

describe("foundation provenance", () => {
  test("citation silence is bounded to the artifacts on hand", () => {
    const report = assessCitations(["a"], []);
    expect(report.cycles).toEqual([]);
    expect(report.statement).toBe("No circularity detected among the 1 artifacts held in this investigation.");
  });

  test("a citation cycle is reported and stays in the log", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Citations");
    const memo = drop(store, investigation.id, "Northline memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station.");
    const log = drop(store, investigation.id, "Harbor Station log", "The Harbor Station log quotes the Northline memo.");
    store.recordCitation(investigation.id, memo.artifactId, log.artifactId);
    store.recordCitation(investigation.id, log.artifactId, memo.artifactId);
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.citation.cycles).toHaveLength(1);
    expect(dossier?.citation.statement).toContain("among the 2 artifacts held in this investigation");
    expect(store.listEvents().some((event) => event.type === "relationship.linked" && event.payload["kind"] === "cites")).toBe(true);
  });

  test("a tombstone hides a claim without deleting the assertion", () => {
    let clock = "2020-01-01T00:00:00.000Z";
    const store = tempStore(() => clock);
    const investigation = store.openInvestigation("Withdrawn");
    clock = "2020-02-01T00:00:00.000Z";
    const filed = drop(store, investigation.id, "Memo", "Northline Instruments lists Kite-4 as withdrawn in 1981.");
    const claimId = filed.claimIds[0]!;
    clock = "2020-03-01T00:00:00.000Z";
    store.tombstone(investigation.id, claimId, "claim");
    expect(store.readInvestigation(investigation.id)?.claims).toHaveLength(0);
    expect(store.readInvestigation(investigation.id, { recordedAt: "2020-02-15T00:00:00.000Z" })?.claims).toHaveLength(1);
    expect(store.listEvents().some((event) => event.type === "claim.asserted")).toBe(true);
    clock = "2020-04-01T00:00:00.000Z";
    store.restore(investigation.id, claimId);
    expect(store.readInvestigation(investigation.id)?.claims).toHaveLength(1);
  });

  test("the dossier lists what is tombstoned, with what each one hides, until it is restored", () => {
    let clock = "2020-01-01T00:00:00.000Z";
    const store = tempStore(() => clock);
    const investigation = store.openInvestigation("Withdrawn");
    const memo = drop(store, investigation.id, "Northline memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station.");
    const log = drop(store, investigation.id, "Harbor log", "Harbor Station logged the Kite-4 relay.");
    expect(store.readInvestigation(investigation.id)!.tombstones).toEqual([]);

    clock = "2020-03-01T00:00:00.000Z";
    store.tombstone(investigation.id, memo.artifactId, "artifact");
    clock = "2020-03-02T00:00:00.000Z";
    store.tombstone(investigation.id, log.claimIds[0]!, "claim");
    const hidden = store.readInvestigation(investigation.id)!;
    expect(hidden.tombstones).toEqual([
      // The artifact's own claims and names are out of view with it; they are counted, not listed one by one.
      { targetId: memo.artifactId, targetKind: "artifact", label: "Northline memo", recordedAt: "2020-03-01T00:00:00.000Z", hides: { claims: memo.claimIds.length, entities: memo.entityIds.length } },
      { targetId: log.claimIds[0], targetKind: "claim", label: "Harbor Station logged the Kite-4 relay.", recordedAt: "2020-03-02T00:00:00.000Z", hides: { claims: 0, entities: 0 } },
    ]);
    expect(memo.claimIds.length).toBeGreaterThan(0);
    // Before the tombstone was recorded there was nothing to list.
    expect(store.readInvestigation(investigation.id, { recordedAt: "2020-02-01T00:00:00.000Z" })!.tombstones).toEqual([]);

    store.restore(investigation.id, memo.artifactId);
    const restored = store.readInvestigation(investigation.id)!;
    expect(restored.tombstones.map((item) => item.targetId)).toEqual([log.claimIds[0]]);
    expect(restored.artifacts.map((item) => item.id)).toContain(memo.artifactId);
    expect(restored.claims.map((item) => item.id)).toEqual(expect.arrayContaining(memo.claimIds));
    // A second tombstone on a restored record is listed again, with its own time.
    clock = "2020-04-01T00:00:00.000Z";
    store.tombstone(investigation.id, memo.artifactId, "artifact");
    expect(store.readInvestigation(investigation.id)!.tombstones.find((item) => item.targetId === memo.artifactId)?.recordedAt).toBe("2020-04-01T00:00:00.000Z");
  });

  test("tombstoning an artifact hides what was read from it, and a re-drop of the same bytes files no second copy", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Withdrawn source");
    const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station.";
    const filed = drop(store, investigation.id, "Memo", text);
    store.tombstone(investigation.id, filed.artifactId, "artifact");
    const hidden = store.readInvestigation(investigation.id)!;
    expect(hidden.artifacts).toHaveLength(0);
    expect(hidden.claims).toHaveLength(0);
    expect(hidden.entities).toHaveLength(0);

    const again = drop(store, investigation.id, "Memo", text);
    expect(again).toMatchObject({ artifactId: filed.artifactId, duplicate: true, tombstoned: true });
    const after = store.readInvestigation(investigation.id)!;
    expect(after.artifacts).toHaveLength(0);
    expect(after.claims).toHaveLength(0);
    expect(after.operations[after.operations.length - 1]?.summary).toContain("tombstoned");
    expect(store.listEvents().filter((event) => event.type === "artifact.preserved")).toHaveLength(1);

    // Restoring the artifact brings its claims and entities back, once, with their own label.
    store.restore(investigation.id, filed.artifactId);
    const restored = store.readInvestigation(investigation.id)!;
    expect(restored.claims.map((claim) => claim.epistemic.status)).toEqual(["source_documented"]);
    expect(restored.entities).toHaveLength(1);
  });

  test("an identity merge is reversible and leaves both entities in the log", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Aliases");
    drop(store, investigation.id, "One memo", "One memo mentions Harbor Station in the log.");
    drop(store, investigation.id, "Two memo", "Two memo mentions Harbor Station in the log.");
    const before = store.readInvestigation(investigation.id);
    expect(before?.identityCandidates).toHaveLength(1);
    const entityIds = before!.identityCandidates[0]!.entityIds;
    const { mergeId } = store.mergeEntities(investigation.id, entityIds, "Harbor Station");
    const merged = store.readInvestigation(investigation.id);
    expect(merged?.identityCandidates).toHaveLength(0);
    expect(merged?.identityMerges.map((merge) => merge.label)).toEqual(["Harbor Station"]);
    expect(merged?.entities).toHaveLength(2);
    store.splitIdentity(investigation.id, mergeId);
    expect(store.readInvestigation(investigation.id)?.identityCandidates).toHaveLength(1);
    expect(store.listEvents().some((event) => event.type === "identity.merged")).toBe(true);
  });

  test("a mention filed after a merge reopens the identity question until the merge covers it", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Late mention");
    drop(store, investigation.id, "One memo", "One memo mentions Harbor Station in the log.");
    drop(store, investigation.id, "Two memo", "Two memo mentions Harbor Station in the log.");
    const first = store.readInvestigation(investigation.id)!.identityCandidates[0]!;
    store.mergeEntities(investigation.id, first.entityIds, "Harbor Station");
    expect(store.readInvestigation(investigation.id)!.openQuestions.filter((question) => question.kind === "identity")).toHaveLength(0);

    const late = drop(store, investigation.id, "Three memo", "Three memo mentions Harbor Station in the log.");
    const reopened = store.readInvestigation(investigation.id)!;
    expect(reopened.identityCandidates).toHaveLength(1);
    expect(reopened.identityCandidates[0]!.entityIds).toEqual([...first.entityIds, late.entityIds[0]]);
    const question = reopened.openQuestions.find((item) => item.kind === "identity")!;
    expect(question.text).toBe("Harbor Station appears in 3 fragments; 1 mention is outside the recorded merge.");
    expect(question.subjectId).toBe(late.entityIds[0]);

    store.mergeEntities(investigation.id, reopened.identityCandidates[0]!.entityIds, "Harbor Station");
    const settled = store.readInvestigation(investigation.id)!;
    expect(settled.identityCandidates).toHaveLength(0);
    expect(settled.openQuestions.filter((item) => item.kind === "identity")).toHaveLength(0);
  });

  test("the weaker side of a contradiction is contradicted", () => {
    const shared = "Kite-4 was withdrawn in 1979.";
    const claims = [
      { id: "early", text: "Kite-4 was withdrawn in 1981.", artifactId: "a" },
      { id: "late", text: shared, artifactId: "b" },
      { id: "late-again", text: shared, artifactId: "c" },
    ];
    const early = classifyClaim(claims[0]!, { claims, contradictions: [{ claimId: "early", otherClaimId: "late" }] });
    const late = classifyClaim(claims[1]!, { claims, contradictions: [{ claimId: "early", otherClaimId: "late" }] });
    expect(early.status).toBe("contradicted");
    expect(early.rule).toBe("contradiction.contradicted");
    expect(late.status).toBe("contested");
  });

  test("ingest stops when the tool-call budget is spent", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Budget", 1);
    drop(store, investigation.id, "Memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station.");
    expect(() => drop(store, investigation.id, "Log", "Harbor Station logged the relay on 12 March 1978.")).toThrow(
      /budget/i,
    );
    expect(store.readInvestigation(investigation.id)?.artifacts).toHaveLength(1);
  });

  test("open questions name conflicts once per pair and cited URLs that are not held", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Questions");
    drop(store, investigation.id, "Memo", "Kite-4 was withdrawn in 1981.");
    drop(store, investigation.id, "Log", "Kite-4 was withdrawn in 1979.");
    drop(store, investigation.id, "Reference", "The notice is at https://example.org/kite4-notice.");
    const dossier = store.readInvestigation(investigation.id)!;
    const conflicts = dossier.openQuestions.filter((question) => question.kind === "conflict");
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.target).toBeTruthy();
    expect(conflicts[0]?.text).toContain("1981");
    expect(conflicts[0]?.text).toContain("1979");
    const missing = dossier.openQuestions.filter((question) => question.kind === "missing_source");
    expect(missing).toHaveLength(1);
    expect(missing[0]?.target).toBe("https://example.org/kite4-notice");
    expect(missing[0]?.text).toContain("Reference cites");
    expect(dossier.openQuestions.filter((question) => question.kind === "contested")).toHaveLength(0);

    // Holding the page closes the missing-source question.
    const page = "The notice.";
    store.ingestDocument({
      investigationId: investigation.id,
      title: "kite4-notice",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from(page),
      text: page,
      validFrom: null,
      extraction: { claims: [], entities: [], mentions: [] },
      sourceUrl: "https://example.org/kite4-notice/",
      acquiredBy: "frontier",
    });
    const after = store.readInvestigation(investigation.id)!;
    expect(after.openQuestions.filter((question) => question.kind === "missing_source")).toHaveLength(0);
    expect(after.artifacts.find((artifact) => artifact.title === "kite4-notice")?.acquiredBy).toBe("frontier");
  });

  test("a cited URL keeps the case of its path; only the host is folded", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Case");
    drop(store, investigation.id, "Reference", "The report is at http://Example.org/Reports/Q3-Final.html.");
    const target = "http://example.org/Reports/Q3-Final.html";
    expect(store.readInvestigation(investigation.id)!.opportunities.find((item) => item.kind === "missing_source")?.target).toBe(target);
    const hold = (sourceUrl: string) =>
      store.ingestDocument({
        investigationId: investigation.id,
        title: sourceUrl,
        mediaType: "text/plain",
        filename: null,
        bytes: Buffer.from(sourceUrl),
        text: null,
        validFrom: null,
        extraction: { claims: [], entities: [], mentions: [] },
        sourceUrl,
      });
    // A different path case is a different page; the same page under another host spelling closes the question.
    hold("http://example.org/reports/q3-final.html");
    expect(store.readInvestigation(investigation.id)!.openQuestions.filter((question) => question.kind === "missing_source").map((question) => question.target)).toEqual([target]);
    hold("http://EXAMPLE.org/Reports/Q3-Final.html");
    expect(store.readInvestigation(investigation.id)!.openQuestions.filter((question) => question.kind === "missing_source")).toHaveLength(0);
  });

  test("raising the budget is an appended event and unblocks the ledger", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Budget", 1);
    drop(store, investigation.id, "Memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station.");
    expect(() => drop(store, investigation.id, "Log", "Harbor Station logged the relay.")).toThrow(/1\/1/);
    expect(() => store.raiseBudget(investigation.id, 1)).toThrow(/only be raised/);
    const raised = store.raiseBudget(investigation.id, 5);
    expect(raised.toolCallLimit).toBe(5);
    drop(store, investigation.id, "Log", "Harbor Station logged the relay.");
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.artifacts).toHaveLength(2);
    expect(dossier?.investigation.toolCallLimit).toBe(5);
    expect(store.listEvents().some((event) => event.type === "investigation.budget_raised" && event.payload["previous"] === 1)).toBe(true);
  });

  test("cross-investigation search returns hits from multiple dossiers", () => {
    const store = tempStore();
    const a = store.openInvestigation("Alpha");
    const b = store.openInvestigation("Beta");
    store.ingestDocument({
      investigationId: a.id,
      title: "A",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from("Northline Instruments memo", "utf8"),
      text: "Northline Instruments memo",
      validFrom: null,
      extraction: { claims: [], entities: [], mentions: [] },
    });
    store.ingestDocument({
      investigationId: b.id,
      title: "B",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from("Harbor Station log", "utf8"),
      text: "Harbor Station log",
      validFrom: null,
      extraction: { claims: [], entities: [], mentions: [] },
    });
    const hits = store.searchAll("Northline");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((hit) => hit.investigationTitle === "Alpha")).toBe(true);
  });

  test("policy is an appended contract and opportunities are ranked and gated by it", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Policy");
    const defaults = store.readInvestigation(investigation.id)!.frontierPolicy;
    expect(defaults).toMatchObject({ autoFetch: true, autoBurrow: true, allowedHosts: [], maxTurnsPerPass: 12 });
    drop(store, investigation.id, "Memo", "Harbor Station logged the relay on 12 March 1978.");
    drop(store, investigation.id, "Log", "Harbor Station logged the relay on 12 March 1979.");
    const before = store.readInvestigation(investigation.id)!;
    const conflict = before.opportunities.find((item) => item.kind === "conflict");
    expect(conflict?.automatic).toBe(true);
    expect(conflict?.reasons).toContain("never campaigned");
    const identity = before.opportunities.find((item) => item.kind === "question");
    expect(identity && conflict && conflict.score > identity.score).toBe(true);

    store.setFrontierPolicy({ investigationId: investigation.id, autoBurrow: false, allowedHosts: ["example.org"], maxTurnsPerPass: 4 });
    const after = store.readInvestigation(investigation.id)!;
    expect(after.frontierPolicy).toMatchObject({ autoFetch: true, autoBurrow: false, allowedHosts: ["example.org"], maxTurnsPerPass: 4 });
    expect(after.opportunities.find((item) => item.kind === "conflict")?.automatic).toBe(false);
    expect(after.opportunities.find((item) => item.kind === "conflict")?.reasons).toContain("burrowing requires approval");
    expect(store.listEvents().filter((event) => event.type === "investigation.policy_set")).toHaveLength(1);
    // Only the changed field moves; the rest carries over from the previous contract.
    store.setFrontierPolicy({ investigationId: investigation.id, autoBurrow: true });
    expect(store.readInvestigation(investigation.id)!.frontierPolicy).toMatchObject({ autoBurrow: true, allowedHosts: ["example.org"], maxTurnsPerPass: 4 });
  });

  test("each investigation keeps its own frontier schedule", () => {
    const store = tempStore();
    const a = store.openInvestigation("A");
    const b = store.openInvestigation("B");
    store.scheduleFrontier({ investigationId: a.id, intervalHours: 6 });
    store.scheduleFrontier({ investigationId: b.id, intervalHours: 48 });
    expect(store.readInvestigation(a.id)!.frontierSchedule?.intervalHours).toBe(6);
    expect(store.readInvestigation(b.id)!.frontierSchedule?.intervalHours).toBe(48);
  });

  test("echoes surface shared entities, bytes, and propositions across investigations, with status disagreement", () => {
    const store = tempStore();
    const a = store.openInvestigation("Alpha");
    const b = store.openInvestigation("Beta");
    const shared = "Harbor Station logged the relay on 12 March 1978.";
    drop(store, a.id, "Memo", shared);
    const bDrop = drop(store, b.id, "Memo", shared);
    drop(store, b.id, "Counter", "Harbor Station logged the relay on 12 March 1979.");
    const bDossier = store.readInvestigation(b.id)!;
    const bShared = bDossier.claims.find((claim) => claim.artifactId === bDrop.artifactId)!;
    const bCounter = bDossier.claims.find((claim) => claim.text.includes("1979"))!;
    store.recordContradiction(b.id, bShared.id, bCounter.id);

    const dossier = store.readInvestigation(a.id)!;
    const kinds = dossier.echoes.map((echo) => echo.kind).sort();
    expect(kinds).toEqual(["artifact", "claim", "entity"]);
    expect(dossier.echoes.every((echo) => echo.otherInvestigationTitle === "Beta")).toBe(true);
    const claimEcho = dossier.echoes.find((echo) => echo.kind === "claim")!;
    expect(claimEcho.label).toBe(shared);
    expect(claimEcho.disagreement).toEqual({ here: "source_documented", there: "contested" });
    expect(dossier.echoes.find((echo) => echo.kind === "entity")?.label).toBe("Harbor Station");
    // Beta sees Alpha back, and an investigation alone has no echoes.
    expect(store.readInvestigation(b.id)!.echoes.some((echo) => echo.otherInvestigationTitle === "Alpha")).toBe(true);
    const lone = store.openInvestigation("Gamma");
    expect(store.readInvestigation(lone.id)!.echoes).toEqual([]);
  });

  test("hypothesis refine and watches persist", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Lab");
    const ingested = store.ingestDocument({
      investigationId: investigation.id,
      title: "Note",
      mediaType: "text/plain",
      filename: null,
      bytes: Buffer.from("Claim one. Claim two.", "utf8"),
      text: "Claim one. Claim two.",
      validFrom: null,
      extraction: {
        claims: [{ text: "Claim one.", start: 0, end: 10 }, { text: "Claim two.", start: 12, end: 22 }],
        entities: [],
        mentions: [],
      },
    });
    const { hypothesisId } = store.proposeHypothesis({
      investigationId: investigation.id,
      text: "Both claims describe the same shipment.",
      subjectId: null,
      author: "investigator",
      kind: "inference",
    });
    const claimId = ingested.claimIds[0] ?? "";
    store.refineHypothesis({
      investigationId: investigation.id,
      hypothesisId,
      falsificationCriteria: "Would fail if claim texts describe different dates.",
      supportClaimIds: claimId ? [claimId] : [],
    });
    if (claimId) store.addWatch({ investigationId: investigation.id, subjectId: claimId });
    const dossier = store.readInvestigation(investigation.id);
    const hypothesis = dossier?.hypotheses.find((item) => item.id === hypothesisId);
    expect(hypothesis?.falsificationCriteria).toContain("fail if");
    expect(dossier?.watches.length).toBe(claimId ? 1 : 0);
  });

  test("a watch whose subject is tombstoned is not ranked as work until the subject is restored", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Stale watch");
    const filed = drop(store, investigation.id, "Memo", "Northline Instruments lists Kite-4 as withdrawn in 1981.");
    const claimId = filed.claimIds[0]!;
    store.addWatch({ investigationId: investigation.id, subjectId: claimId });
    const watchOpportunities = () => store.readInvestigation(investigation.id)!.opportunities.filter((item) => item.kind === "watch");
    expect(watchOpportunities().map((item) => item.subjectId)).toEqual([claimId]);
    store.tombstone(investigation.id, claimId, "claim");
    expect(watchOpportunities()).toEqual([]);
    expect(store.readInvestigation(investigation.id)!.watches).toHaveLength(1);
    store.restore(investigation.id, claimId);
    expect(watchOpportunities().map((item) => item.subjectId)).toEqual([claimId]);
  });

  test("the revisit interval is bounded; a schedule outside the range is refused and nothing is recorded", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Interval");
    for (const intervalHours of [-5, 0, 0.5, 721, 1e15, Number.NaN]) {
      expect(() => store.scheduleFrontier({ investigationId: investigation.id, intervalHours })).toThrow(/between 1 and 720 hours/);
    }
    expect(store.readInvestigation(investigation.id)!.frontierSchedule).toBeNull();
    expect(store.scheduleFrontier({ investigationId: investigation.id, intervalHours: 1 }).nextDueAt).toBeTruthy();
  });

  test("frontier schedule is projected on the dossier", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Watch");
    const { nextDueAt } = store.scheduleFrontier({ investigationId: investigation.id, intervalHours: 12 });
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.frontierSchedule?.nextDueAt).toBe(nextDueAt);
    expect(dossier?.frontierSchedule?.intervalHours).toBe(12);
  });

  test("agent campaigns persist on the ledger", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Agents");
    store.recordAgentCampaign({
      investigationId: investigation.id,
      kind: "burrow",
      subjectId: "claim-1",
      traces: [{ taskId: "t1", role: "investigator", model: "scripted", status: "completed", toolCalls: 1, turns: 2, findings: [], uncertainty: "", nextActions: [], error: null }],
    });
    const dossier = store.readInvestigation(investigation.id);
    expect(dossier?.agentCampaigns).toHaveLength(1);
    expect(dossier?.agentCampaigns[0]?.kind).toBe("burrow");
  });

  test("export returns the original events and the current dossier", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Export");
    drop(store, investigation.id, "Memo", "Northline Instruments shipped the Kite-4 relay to Harbor Station.");
    const exported = store.exportInvestigation(investigation.id);
    expect(exported.events.some((event) => event.type === "artifact.preserved" && event.payload["title"] === "Memo")).toBe(true);
    expect(exported.dossier.investigation.title).toBe("Export");
    expect(exported.dossier.citation.statement).toContain("No circularity detected");
  });

  test("export carries the budget raise, so the exported log explains its own cap", () => {
    const store = tempStore();
    const investigation = store.openInvestigation("Raised", 1);
    const other = store.openInvestigation("Other", 1);
    store.raiseBudget(investigation.id, 300);
    store.raiseBudget(other.id, 9);
    const exported = store.exportInvestigation(investigation.id);
    const raises = exported.events.filter((event) => event.type === "investigation.budget_raised");
    expect(raises.map((event) => event.payload["toolCallLimit"])).toEqual([300]);
    expect(exported.dossier.investigation.toolCallLimit).toBe(300);
  });
});
