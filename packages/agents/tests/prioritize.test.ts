import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { openStore, type EvidenceStore } from "@rabbit-hole/evidence";
import { allocateTurns, investigate, rankTasks, scoreTask, type LanguageModel } from "../src/index.js";

const stores: EvidenceStore[] = [];
afterEach(() => {
  for (const store of stores) store.close();
  stores.length = 0;
});

const MEMO = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";

function seed() {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-gain-"));
  const store = openStore({ dbPath: path.join(dir, "ledger.sqlite"), blobDir: path.join(dir, "blobs") });
  stores.push(store);
  const investigation = store.openInvestigation("Kite-4");
  const filed = store.ingestDocument({
    investigationId: investigation.id,
    title: "Northline memo",
    mediaType: "text/plain",
    filename: null,
    bytes: Buffer.from(MEMO),
    text: MEMO,
    validFrom: "1978-03-12",
    extraction: { claims: [{ text: MEMO, start: 0, end: MEMO.length }], entities: [], mentions: [] },
  });
  return { store, investigationId: investigation.id, claimId: filed.claimIds[0]! };
}

const context = { subject: `${MEMO} Northline memo`, held: [MEMO], openQuestions: ["Who received the relay at Harbor Station?"] };

describe("information gain", () => {
  test("relevance and novelty are read from terms; on-subject work asking for new material scores highest", () => {
    const novel = scoreTask({ objective: "Find the Harbor Station receiving ledger and the customs manifest for the Kite-4 relay", done: null }, context);
    const held = scoreTask({ objective: "Confirm Northline Instruments shipped the Kite-4 relay to Harbor Station in March 1978", done: null }, context);
    const drift = scoreTask({ objective: "Survey Lisbon weather patterns during the 1978 tourist season", done: null }, context);
    expect(novel.relevance).toBeGreaterThan(0.3);
    expect(novel.novelty).toBeGreaterThan(0.5);
    expect(held.novelty).toBeLessThan(0.1);
    expect(drift.relevance).toBeLessThan(0.15); // only "1978" is shared
    expect(novel.gain).toBeGreaterThan(held.gain);
    expect(held.gain).toBeGreaterThan(drift.gain);
    // A completion criterion makes a task measurable, which is worth a little on its own.
    expect(scoreTask({ objective: "Find the Harbor Station receiving ledger", done: "the ledger names the receiving officer" }, context).gain).toBeGreaterThan(
      scoreTask({ objective: "Find the Harbor Station receiving ledger", done: null }, context).gain,
    );
  });

  test("ranking skips off-subject and already-held tasks with reasons, keeps short tasks it cannot judge, and shares turns by gain", () => {
    const tasks = [
      { role: "investigator" as const, objective: "Survey Lisbon weather patterns during the 1978 tourist season", done: null },
      { role: "investigator" as const, objective: "Confirm Northline Instruments shipped the Kite-4 relay to Harbor Station in March 1978", done: null },
      { role: "source" as const, objective: "Find the Harbor Station receiving ledger and the customs manifest for the Kite-4 relay", done: "the ledger names the receiving officer" },
      { role: "investigator" as const, objective: "Read the memo.", done: null },
    ];
    const { ranked, skipped } = rankTasks(tasks, context);
    expect(ranked.map((item) => item.task.objective.slice(0, 20))).toEqual(["Find the Harbor Stat", "Read the memo."]);
    expect(skipped.map((item) => [item.task.objective.slice(0, 14), item.reason.split(":")[0]])).toEqual([
      ["Survey Lisbon ", "off-subject"],
      ["Confirm Northl", "already held"],
    ]);
    expect(allocateTurns(10, [0.8, 0.2])).toEqual([8, 2]);
    expect(allocateTurns(10, [0, 0])).toEqual([5, 5]);
    // Shares never add up to more than the total. A total too small to give every branch the floor
    // funds the highest-gain branches and leaves the rest at 0.
    expect(allocateTurns(3, [0.9, 0.1])).toEqual([3, 0]);
    expect(allocateTurns(8, [0.9, 0.1, 0.1])).toEqual([4, 2, 2]);
    expect(allocateTurns(4, [0.1, 0.9, 0.5])).toEqual([0, 2, 2]);
    expect(allocateTurns(1, [0.5, 0.5, 0.5])).toEqual([0, 0, 0]);
    expect(allocateTurns(0, [0.5])).toEqual([0]);
  });

  test("a burrow runs the ranked branches, records the decision on the ledger, and pursues the best follow-up rather than the first", async () => {
    const { store, investigationId, claimId } = seed();
    const finish = (extra: Record<string, unknown>) => JSON.stringify({ action: "finish", tasks: [], findings: [], uncertainty: "", nextActions: [], ...extra });
    const seen: string[] = [];
    const model: LanguageModel = {
      id: "gain-scripted",
      async complete({ system, messages }) {
        const role = /You are the (\w+) agent/.exec(system)?.[1] ?? "";
        const objective = messages[0]!.content.split("\n")[1] ?? "";
        seen.push(`${role}: ${objective.slice(0, 40)}`);
        if (role === "planner") {
          return finish({
            tasks: [
              { role: "investigator", objective: "Survey Lisbon weather patterns during the 1978 tourist season", done: null },
              { role: "investigator", objective: "Find the Harbor Station receiving ledger and the customs manifest for the Kite-4 relay", done: "the ledger names the receiving officer" },
            ],
          });
        }
        if (objective.startsWith("Find the Harbor Station")) {
          return finish({
            findings: [{ text: "The receiving ledger is not among the held artifacts.", kind: "inference", subjectId: null }],
            nextActions: [
              "Confirm Northline Instruments shipped the Kite-4 relay to Harbor Station in March 1978",
              "Locate the Harbor Station port authority archive index for 1978 receiving ledgers",
            ],
          });
        }
        return finish({ findings: [{ text: "Archive index request drafted.", kind: "inference", subjectId: null }] });
      },
    };
    const result = await investigate({ store, model, investigationId, subjectId: claimId, depth: 2, maxTurns: 10, maxToolCalls: 6 });

    const skipped = result.branches.find((branch) => branch.status === "skipped");
    expect(skipped?.objective).toContain("Lisbon");
    expect(skipped?.skipReason).toContain("off-subject");
    expect(skipped?.gain?.relevance).toBeLessThan(0.15);
    const ran = result.branches.find((branch) => branch.status === "completed");
    expect(ran?.objective).toContain("Harbor Station receiving ledger");
    expect(ran?.gain?.gain).toBeGreaterThan(0.3);
    expect(ran?.depth).toBe(2);
    // The second next action was pursued because the first only restated what the ledger holds.
    expect(seen.some((entry) => entry.includes("Locate the Harbor Station port authority"))).toBe(true);
    expect(seen.some((entry) => entry.includes("Confirm Northline Instruments shipped"))).toBe(false);
    expect(seen.some((entry) => entry.includes("Lisbon"))).toBe(false);

    const steps = store.readInvestigation(investigationId)!.operations.filter((op) => op.kind === "agent.prioritize");
    expect(steps).toHaveLength(2);
    expect(steps[0]!.summary).toContain("#1 gain");
    expect(steps[0]!.summary).toContain("skipped (off-subject");
    expect(steps[1]!.summary).toContain("follow-up gain");
    expect(steps[1]!.summary).toContain("not pursued");
  });
});
