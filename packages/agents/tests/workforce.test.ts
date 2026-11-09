import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { conveneTribunal, investigate, scriptedModel } from "../src/index.js";

const stores: EvidenceStore[] = [];

function tempStore(): EvidenceStore {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-agents-"));
  const store = openStore({
    dbPath: path.join(dir, "ledger.sqlite"),
    blobDir: path.join(dir, "blobs"),
  });
  stores.push(store);
  return store;
}

afterEach(() => {
  for (const store of stores) store.close();
  stores.length = 0;
});

function seed() {
  const store = tempStore();
  const investigation = store.openInvestigation("Kite-4");
  const text = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
  const filed = store.ingestDocument({
    investigationId: investigation.id,
    title: "Northline memo",
    mediaType: "text/plain",
    filename: null,
    bytes: Buffer.from(text),
    text,
    validFrom: "1978-03-12",
    extraction: {
      claims: [{ text, start: 0, end: text.length }],
      entities: [],
      mentions: [],
    },
  });
  return { store, investigationId: investigation.id, claimId: filed.claimIds[0]!, artifactId: filed.artifactId, text };
}

describe("agent workforce", () => {
  test("a retrieved finding must appear in a tool observation, and an inference is not a claim", async () => {
    const { store, investigationId, claimId, text } = seed();
    const model = scriptedModel([
      JSON.stringify({
        action: "finish",
        tasks: [{ role: "investigator", objective: "Check the memo." }],
        findings: [],
        uncertainty: "",
        nextActions: [],
      }),
      JSON.stringify({ action: "tool", tool: "search", input: { query: "Kite-4" } }),
      JSON.stringify({
        action: "finish",
        tasks: [],
        findings: [
          { text, kind: "retrieved", subjectId: claimId },
          { text: "The relay was probably a cover designation.", kind: "retrieved", subjectId: claimId },
        ],
        uncertainty: "The second sentence was not in a tool result.",
        nextActions: [],
      }),
    ]);
    const { traces } = await investigate({
      store,
      model,
      investigationId,
      subjectId: claimId,
      maxTurns: 6,
      maxToolCalls: 4,
    });
    const investigator = traces.find((trace) => trace.role === "investigator");
    expect(investigator?.findings.map((finding) => finding.kind)).toEqual(["retrieved", "unverified"]);
    const dossier = store.readInvestigation(investigationId);
    expect(dossier?.claims).toHaveLength(1);
    expect(dossier?.hypotheses.some((item) => item.text.includes("cover designation"))).toBe(true);
    expect(dossier?.operations.some((operation) => operation.kind === "agent.tool" && operation.summary.includes("search"))).toBe(true);
  });

  test("the skeptic does not see the evidence agent's finish", async () => {
    const { store, investigationId, claimId } = seed();
    const finish = (text: string) =>
      JSON.stringify({
        action: "finish",
        tasks: [],
        findings: [{ text, kind: "inference", subjectId: claimId }],
        uncertainty: "",
        nextActions: [],
      });
    const model = scriptedModel([
      finish("ONLY-EVIDENCE-SECRET"),
      finish("A simpler explanation is a routine shipment."),
      finish("The claim is anchored to one artifact."),
      finish("The panel disagrees about whether the shipment is ordinary."),
    ]);
    await conveneTribunal({ store, model, investigationId, claimId, maxTurns: 8, maxToolCalls: 2 });
    const skeptic = model.calls[1];
    expect(JSON.stringify(skeptic)).not.toContain("ONLY-EVIDENCE-SECRET");
    expect(JSON.stringify(model.calls[3])).toContain("ONLY-EVIDENCE-SECRET");
    expect(JSON.stringify(model.calls[3])).toContain("routine shipment");
  });

  test("the planner's tasks are the ones that run", async () => {
    const { store, investigationId, claimId } = seed();
    const model = scriptedModel([
      JSON.stringify({
        action: "finish",
        tasks: [{ role: "investigator", objective: "Read the memo and stop." }],
        findings: [],
        uncertainty: "",
        nextActions: [],
      }),
      JSON.stringify({
        action: "finish",
        tasks: [],
        findings: [{ text: "The memo names a shipment.", kind: "inference", subjectId: claimId }],
        uncertainty: "No second source was opened.",
        nextActions: ["Look for the Harbor Station log."],
      }),
    ]);
    const { traces } = await investigate({ store, model, investigationId, subjectId: claimId, depth: 1 });
    expect(traces.map((trace) => trace.role)).toEqual(["planner", "investigator"]);
    expect(traces[1]?.uncertainty).toContain("No second source");
  });
});
