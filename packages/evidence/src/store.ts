import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dossierFrom, project, searchAllFold, searchFold } from "./project.js";
import type {
  AsOf,
  Dossier,
  EventType,
  IngestInput,
  IngestResult,
  Investigation,
  GlobalSearchHit,
  SearchFilter,
  SearchHit,
  StoredEvent,
  Artifact,
} from "./types.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,
  stream_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  valid_from TEXT,
  valid_to TEXT,
  recorded_at TEXT NOT NULL,
  caused_by TEXT,
  supersedes TEXT
);
CREATE INDEX IF NOT EXISTS events_recorded ON events(recorded_at, seq);
`;

type EventRow = {
  id: string;
  seq: number;
  stream_id: string;
  type: string;
  payload: string;
  valid_from: string | null;
  valid_to: string | null;
  recorded_at: string;
  caused_by: string | null;
  supersedes: string | null;
};

export class StoreError extends Error {
  constructor(
    readonly code: "not_found" | "bad_request" | "too_large",
    message: string,
  ) {
    super(message);
  }
}

export type StoreOptions = {
  dbPath: string;
  blobDir: string;
  now?: () => string;
  id?: () => string;
};

export const DEFAULT_TOOL_CALL_LIMIT = 200;
/** A scheduled revisit runs no more often than hourly and no less often than every 30 days. */
export const MIN_FRONTIER_INTERVAL_HOURS = 1;
export const MAX_FRONTIER_INTERVAL_HOURS = 720;

export class EvidenceStore {
  private constructor(
    private readonly db: DatabaseSync,
    private readonly blobDir: string,
    private readonly now: () => string,
    private readonly id: () => string,
  ) {}

  static open(options: StoreOptions): EvidenceStore {
    mkdirSync(path.dirname(options.dbPath), { recursive: true });
    mkdirSync(options.blobDir, { recursive: true });
    const db = new DatabaseSync(options.dbPath);
    db.exec(SCHEMA);
    return new EvidenceStore(
      db,
      options.blobDir,
      options.now ?? (() => new Date().toISOString()),
      options.id ?? (() => randomUUID()),
    );
  }

  close(): void {
    this.db.close();
  }

  listEvents(asOf?: AsOf): StoredEvent[] {
    return this.load(asOf);
  }

  openInvestigation(title: string, toolCallLimit = DEFAULT_TOOL_CALL_LIMIT): Investigation {
    const id = this.id();
    const recordedAt = this.now();
    const clean = title.trim() || "Untitled investigation";
    const limit = Number.isFinite(toolCallLimit) && toolCallLimit > 0 ? Math.floor(toolCallLimit) : DEFAULT_TOOL_CALL_LIMIT;
    this.tx(() => {
      this.append({
        id,
        streamId: id,
        type: "investigation.opened",
        payload: { title: clean, toolCallLimit: limit },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: null,
        supersedes: null,
      });
    });
    return { id, title: clean, openedAt: recordedAt, toolCallLimit: limit };
  }

  /** An explicit analyst decision, kept in the log. The cap can only go up; the old cap stays visible. */
  raiseBudget(investigationId: string, toolCallLimit: number): Investigation {
    this.requireInvestigation(investigationId);
    const current = this.listInvestigations().find((item) => item.id === investigationId);
    const limit = Math.floor(toolCallLimit);
    if (!Number.isFinite(limit) || limit <= 0) throw new StoreError("bad_request", "Budget must be a positive number.");
    if (current && limit <= current.toolCallLimit) {
      throw new StoreError("bad_request", `Budget is already ${current.toolCallLimit}; it can only be raised.`);
    }
    this.tx(() => {
      this.append({
        id: this.id(),
        streamId: investigationId,
        type: "investigation.budget_raised",
        payload: { toolCallLimit: limit, previous: current?.toolCallLimit ?? null },
        validFrom: null,
        validTo: null,
        recordedAt: this.now(),
        causedBy: null,
        supersedes: null,
      });
    });
    const found = this.listInvestigations().find((item) => item.id === investigationId);
    if (!found) throw new StoreError("not_found", "Investigation not found.");
    return found;
  }

  retitle(investigationId: string, title: string): Investigation {
    this.requireInvestigation(investigationId);
    const clean = title.trim();
    if (!clean) throw new StoreError("bad_request", "Title is empty.");
    this.tx(() => {
      this.append({
        id: this.id(),
        streamId: investigationId,
        type: "investigation.retitled",
        payload: { title: clean },
        validFrom: null,
        validTo: null,
        recordedAt: this.now(),
        causedBy: null,
        supersedes: null,
      });
    });
    const found = this.listInvestigations().find((item) => item.id === investigationId);
    if (!found) throw new StoreError("not_found", "Investigation not found.");
    return found;
  }

  listInvestigations(asOf?: AsOf): Investigation[] {
    const events = this.load(asOf);
    const map = new Map<string, Investigation>();
    for (const event of events) {
      if (event.type === "investigation.opened") {
        const title = typeof event.payload["title"] === "string" ? event.payload["title"] : "Untitled investigation";
        const toolCallLimit = typeof event.payload["toolCallLimit"] === "number" ? event.payload["toolCallLimit"] : DEFAULT_TOOL_CALL_LIMIT;
        map.set(event.streamId, { id: event.streamId, title, openedAt: event.recordedAt, toolCallLimit });
      }
      if (event.type === "investigation.budget_raised") {
        const current = map.get(event.streamId);
        const toolCallLimit = event.payload["toolCallLimit"];
        if (current && typeof toolCallLimit === "number") current.toolCallLimit = toolCallLimit;
      }
      if (event.type === "investigation.retitled") {
        const current = map.get(event.streamId);
        const title = typeof event.payload["title"] === "string" ? event.payload["title"] : "";
        if (current && title) current.title = title;
      }
    }
    return [...map.values()];
  }

  ingestDocument(input: IngestInput): IngestResult {
    this.requireInvestigation(input.investigationId);
    this.assertBudget(input.investigationId);
    if (input.text && input.text.length > 1_000_000) {
      throw new StoreError("too_large", "Text longer than 1,000,000 characters.");
    }
    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const existing = this.findArtifact(input.investigationId, sha256);
    if (existing) {
      const operationId = this.id();
      this.tx(() => {
        this.append({
          id: operationId,
          streamId: operationId,
          type: "operation.recorded",
          payload: {
            investigationId: input.investigationId,
            kind: "ingest.duplicate",
            status: "skipped",
            summary: existing.tombstoned
              ? `Duplicate of ${sha256.slice(0, 12)}, which is tombstoned. Nothing was added; restore the artifact to bring it back.`
              : `Duplicate of ${sha256.slice(0, 12)}. Extraction skipped.`,
            artifactId: existing.id,
          },
          validFrom: null,
          validTo: null,
          recordedAt: this.now(),
          causedBy: null,
          supersedes: null,
        });
      });
      return { artifactId: existing.id, duplicate: true, tombstoned: existing.tombstoned, claimIds: [], entityIds: [], operationId };
    }

    const artifactId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    const entityIds: string[] = [];
    const claimIds: string[] = [];
    const blobPath = path.join(this.blobDir, sha256);

    this.tx(() => {
      if (!existsSync(blobPath)) writeFileSync(blobPath, input.bytes);
      this.append({
        id: operationId,
        streamId: operationId,
        type: "operation.recorded",
        payload: {
          investigationId: input.investigationId,
          kind: "ingest.document",
          status: "completed",
          summary: `Preserved ${input.bytes.byteLength} bytes. ${input.extraction.entities.length} entities, ${input.extraction.claims.length} claims.`,
          artifactId,
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: null,
        supersedes: null,
      });
      this.append({
        id: artifactId,
        streamId: artifactId,
        type: "artifact.preserved",
        payload: {
          investigationId: input.investigationId,
          title: input.title.trim() || "Untitled fragment",
          mediaType: input.mediaType,
          sha256,
          byteLength: input.bytes.byteLength,
          text: input.text,
          filename: input.filename,
          sourceUrl: input.sourceUrl ?? null,
          acquiredBy: input.acquiredBy ?? null,
        },
        validFrom: input.validFrom,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });

      input.extraction.entities.forEach((entity, index) => {
        const entityId = this.id();
        entityIds[index] = entityId;
        this.append({
          id: entityId,
          streamId: entityId,
          type: "entity.noted",
          payload: {
            investigationId: input.investigationId,
            name: entity.text,
            kind: entity.kind,
            artifactId,
            start: entity.start,
            end: entity.end,
          },
          validFrom: input.validFrom,
          validTo: null,
          recordedAt,
          causedBy: operationId,
          supersedes: null,
        });
      });

      input.extraction.claims.forEach((claim, index) => {
        const claimId = this.id();
        claimIds[index] = claimId;
        this.append({
          id: claimId,
          streamId: claimId,
          type: "claim.asserted",
          payload: {
            investigationId: input.investigationId,
            text: claim.text,
            artifactId,
            start: claim.start,
            end: claim.end,
          },
          validFrom: input.validFrom,
          validTo: null,
          recordedAt,
          causedBy: operationId,
          supersedes: null,
        });
        const sourced = this.id();
        this.append({
          id: sourced,
          streamId: sourced,
          type: "relationship.linked",
          payload: {
            investigationId: input.investigationId,
            fromId: claimId,
            toId: artifactId,
            kind: "sourced_from",
          },
          validFrom: input.validFrom,
          validTo: null,
          recordedAt,
          causedBy: operationId,
          supersedes: null,
        });
      });

      for (const mention of input.extraction.mentions) {
        const claimId = claimIds[mention.claimIndex];
        const entityId = entityIds[mention.entityIndex];
        if (!claimId || !entityId) {
          throw new StoreError("bad_request", "Extraction mention index is out of range.");
        }
        const linkId = this.id();
        this.append({
          id: linkId,
          streamId: linkId,
          type: "relationship.linked",
          payload: {
            investigationId: input.investigationId,
            fromId: claimId,
            toId: entityId,
            kind: "mentions",
          },
          validFrom: input.validFrom,
          validTo: null,
          recordedAt,
          causedBy: operationId,
          supersedes: null,
        });
      }
    });

    return { artifactId, duplicate: false, tombstoned: false, claimIds, entityIds, operationId };
  }

  recordContradiction(
    investigationId: string,
    claimId: string,
    otherClaimId: string,
    author: string = "analyst",
  ): { operationId: string; duplicate: boolean } {
    this.assertBudget(investigationId);
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    if (claimId === otherClaimId) throw new StoreError("bad_request", "A claim cannot contradict itself.");
    const ids = new Set(dossier.claims.map((claim) => claim.id));
    if (!ids.has(claimId) || !ids.has(otherClaimId)) {
      throw new StoreError("bad_request", "Both claims must belong to this investigation.");
    }
    const already = dossier.relationships.some(
      (rel) => rel.kind === "contradicts" && samePair(rel.fromId, rel.toId, claimId, otherClaimId),
    ) || dossier.graph.edges.some(
      (edge) => edge.kind === "contradicts" && samePair(edge.from, edge.to, claimId, otherClaimId),
    );
    if (already) {
      const operationId = this.id();
      this.tx(() => {
        this.append({
          id: operationId,
          streamId: operationId,
          type: "operation.recorded",
          payload: {
            investigationId,
            kind: "contradiction.record",
            status: "skipped",
            summary: "Contradiction already recorded.",
            artifactId: null,
          },
          validFrom: null,
          validTo: null,
          recordedAt: this.now(),
          causedBy: null,
          supersedes: null,
        });
      });
      return { operationId, duplicate: true };
    }

    const operationId = this.id();
    const contradictionId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.append({
        id: operationId,
        streamId: operationId,
        type: "operation.recorded",
        payload: {
          investigationId,
          kind: "contradiction.record",
          status: "completed",
          summary: `Recorded a contradiction between two claims (by ${author}).`,
          artifactId: null,
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: null,
        supersedes: null,
      });
      this.append({
        id: contradictionId,
        streamId: contradictionId,
        type: "contradiction.recorded",
        payload: { investigationId, claimId, otherClaimId, author },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { operationId, duplicate: false };
  }

  recordCitation(
    investigationId: string,
    fromArtifactId: string,
    toArtifactId: string,
  ): { operationId: string; duplicate: boolean } {
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    if (fromArtifactId === toArtifactId) throw new StoreError("bad_request", "An artifact cannot cite itself.");
    const ids = new Set(dossier.artifacts.map((artifact) => artifact.id));
    if (!ids.has(fromArtifactId) || !ids.has(toArtifactId)) {
      throw new StoreError("bad_request", "Both artifacts must belong to this investigation.");
    }
    const already = dossier.relationships.some(
      (rel) => rel.kind === "cites" && rel.fromId === fromArtifactId && rel.toId === toArtifactId,
    );
    const operationId = this.id();
    const recordedAt = this.now();
    if (already) {
      this.tx(() => {
        this.appendOperation(operationId, investigationId, "citation.record", "skipped", "Citation already recorded.", fromArtifactId, recordedAt);
      });
      return { operationId, duplicate: true };
    }
    const linkId = this.id();
    this.tx(() => {
      this.appendOperation(operationId, investigationId, "citation.record", "completed", "Recorded a citation between artifacts.", fromArtifactId, recordedAt);
      this.append({
        id: linkId,
        streamId: linkId,
        type: "relationship.linked",
        payload: { investigationId, fromId: fromArtifactId, toId: toArtifactId, kind: "cites" },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { operationId, duplicate: false };
  }

  /** A fresh snapshot of the same source replaced an older one. Both stay; the link says which is newer. */
  recordSupersession(investigationId: string, newArtifactId: string, oldArtifactId: string, author: string): { operationId: string } {
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    if (newArtifactId === oldArtifactId) throw new StoreError("bad_request", "An artifact cannot supersede itself.");
    const ids = new Set(dossier.artifacts.map((artifact) => artifact.id));
    if (!ids.has(newArtifactId) || !ids.has(oldArtifactId)) {
      throw new StoreError("bad_request", "Both artifacts must belong to this investigation.");
    }
    const operationId = this.id();
    const linkId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(operationId, investigationId, "frontier.change", "completed", `Source changed; new snapshot supersedes ${oldArtifactId.slice(0, 8)} (by ${author}).`, newArtifactId, recordedAt);
      this.append({
        id: linkId,
        streamId: linkId,
        type: "relationship.linked",
        payload: { investigationId, fromId: newArtifactId, toId: oldArtifactId, kind: "supersedes", author },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { operationId };
  }

  recordBriefing(input: {
    investigationId: string;
    title: string;
    lines: { text: string; subjectId: string | null }[];
    actions: string[];
  }): { briefingId: string } {
    this.requireInvestigation(input.investigationId);
    const briefingId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(operationId, input.investigationId, "frontier.briefing", "completed", `${input.title}: ${input.lines.length} change${input.lines.length === 1 ? "" : "s"}.`, null, recordedAt);
      this.append({
        id: briefingId,
        streamId: briefingId,
        type: "frontier.briefing",
        payload: {
          investigationId: input.investigationId,
          title: input.title,
          lines: input.lines.slice(0, 40),
          actions: input.actions.slice(0, 10),
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { briefingId };
  }

  tombstone(investigationId: string, targetId: string, targetKind: "artifact" | "claim" | "entity"): { operationId: string } {
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    const present =
      (targetKind === "artifact" && dossier.artifacts.some((item) => item.id === targetId)) ||
      (targetKind === "claim" && dossier.claims.some((item) => item.id === targetId)) ||
      (targetKind === "entity" && dossier.entities.some((item) => item.id === targetId));
    if (!present) throw new StoreError("bad_request", "That record is not in the current dossier.");
    const operationId = this.id();
    const tombstoneId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(operationId, investigationId, "record.tombstone", "completed", `Tombstoned ${targetKind}.`, null, recordedAt);
      this.append({
        id: tombstoneId,
        streamId: tombstoneId,
        type: "record.tombstoned",
        payload: { investigationId, targetId, targetKind },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { operationId };
  }

  restore(investigationId: string, targetId: string): { operationId: string } {
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    const visible =
      dossier.artifacts.some((item) => item.id === targetId) ||
      dossier.claims.some((item) => item.id === targetId) ||
      dossier.entities.some((item) => item.id === targetId);
    if (visible) throw new StoreError("bad_request", "That record is already visible.");
    const tombstoned = this.load().some(
      (event) =>
        event.type === "record.tombstoned" &&
        event.payload["investigationId"] === investigationId &&
        event.payload["targetId"] === targetId,
    );
    if (!tombstoned) throw new StoreError("bad_request", "That record has no tombstone.");
    const operationId = this.id();
    const restoreId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(operationId, investigationId, "record.restore", "completed", "Restored a tombstoned record.", null, recordedAt);
      this.append({
        id: restoreId,
        streamId: restoreId,
        type: "record.restored",
        payload: { investigationId, targetId },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { operationId };
  }

  mergeEntities(investigationId: string, entityIds: string[], label: string): { mergeId: string } {
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    const unique = [...new Set(entityIds)];
    if (unique.length < 2) throw new StoreError("bad_request", "A merge needs two entities.");
    const known = new Set(dossier.entities.map((entity) => entity.id));
    if (unique.some((id) => !known.has(id))) throw new StoreError("bad_request", "Every entity must belong to this investigation.");
    const mergeId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    const clean = label.trim() || "Merged identity";
    this.tx(() => {
      this.appendOperation(operationId, investigationId, "identity.merge", "completed", `Merged ${unique.length} entities as ${clean}.`, null, recordedAt);
      this.append({
        id: mergeId,
        streamId: mergeId,
        type: "identity.merged",
        payload: { investigationId, entityIds: unique, label: clean },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { mergeId };
  }

  splitIdentity(investigationId: string, mergeId: string): { operationId: string } {
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    if (!dossier.identityMerges.some((merge) => merge.id === mergeId)) {
      throw new StoreError("bad_request", "That merge is not active.");
    }
    const operationId = this.id();
    const splitId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(operationId, investigationId, "identity.split", "completed", "Split a merged identity.", null, recordedAt);
      this.append({
        id: splitId,
        streamId: splitId,
        type: "identity.split",
        payload: { investigationId, mergeEventId: mergeId },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: mergeId,
      });
    });
    return { operationId };
  }

  exportInvestigation(investigationId: string): {
    exportedAt: string;
    investigationId: string;
    events: StoredEvent[];
    dossier: Dossier;
  } {
    const dossier = this.readInvestigation(investigationId);
    if (!dossier) throw new StoreError("not_found", "Investigation not found.");
    const events = this.load().filter((event) => belongsToInvestigation(event, investigationId));
    return { exportedAt: this.now(), investigationId, events, dossier };
  }

  proposeHypothesis(input: {
    investigationId: string;
    text: string;
    subjectId: string | null;
    author: string;
    kind: "inference" | "gap" | "finding";
  }): { hypothesisId: string } {
    this.requireInvestigation(input.investigationId);
    this.assertBudget(input.investigationId);
    const text = input.text.trim();
    if (!text) throw new StoreError("bad_request", "A hypothesis needs text.");
    const hypothesisId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(
        operationId,
        input.investigationId,
        "hypothesis.propose",
        "completed",
        text.slice(0, 180),
        null,
        recordedAt,
      );
      this.append({
        id: hypothesisId,
        streamId: hypothesisId,
        type: "hypothesis.proposed",
        payload: {
          investigationId: input.investigationId,
          text,
          subjectId: input.subjectId,
          author: input.author,
          kind: input.kind,
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { hypothesisId };
  }

  recordAgentCampaign(input: {
    investigationId: string;
    kind: "burrow" | "tribunal" | "frontier";
    subjectId: string;
    traces: Record<string, unknown>[];
    objective?: string | null | undefined;
    branches?: Record<string, unknown>[] | undefined;
    outcome?: Record<string, number> | null | undefined;
  }): { campaignId: string } {
    this.requireInvestigation(input.investigationId);
    this.assertBudget(input.investigationId);
    const campaignId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    const summary = `${input.kind} on ${input.subjectId.slice(0, 8)} · ${input.traces.length} tasks${input.branches?.length ? ` · ${input.branches.length} branches` : ""}`;
    this.tx(() => {
      this.appendOperation(operationId, input.investigationId, `agent.${input.kind}`, "completed", summary, null, recordedAt);
      this.append({
        id: campaignId,
        streamId: campaignId,
        type: "agent.campaign.recorded",
        payload: {
          investigationId: input.investigationId,
          kind: input.kind,
          subjectId: input.subjectId,
          traces: input.traces,
          ...(input.objective ? { objective: input.objective } : {}),
          ...(input.branches ? { branches: input.branches } : {}),
          ...(input.outcome ? { outcome: input.outcome } : {}),
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { campaignId };
  }

  recordAgentStep(input: {
    investigationId: string;
    taskId: string;
    role: string;
    kind: string;
    summary: string;
    model: string;
  }): { operationId: string } {
    this.requireInvestigation(input.investigationId);
    this.assertBudget(input.investigationId);
    const operationId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.append({
        id: operationId,
        streamId: operationId,
        type: "operation.recorded",
        payload: {
          investigationId: input.investigationId,
          kind: input.kind,
          status: "completed",
          summary: input.summary.slice(0, 500),
          artifactId: null,
          taskId: input.taskId,
          role: input.role,
          model: input.model,
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: null,
        supersedes: null,
      });
    });
    return { operationId };
  }

  readInvestigation(investigationId: string, asOf?: AsOf): Dossier | null {
    return dossierFrom(this.load(asOf), investigationId, asOf);
  }

  getArtifact(artifactId: string): Artifact | null {
    return project(this.load()).artifacts.get(artifactId) ?? null;
  }

  search(investigationId: string, query: string, asOf?: AsOf, filter?: SearchFilter): SearchHit[] {
    if (!this.listInvestigations(asOf).some((item) => item.id === investigationId)) {
      throw new StoreError("not_found", "Investigation not found.");
    }
    return searchFold(this.load(asOf), investigationId, query, asOf, filter);
  }

  searchAll(query: string, asOf?: AsOf, filter?: SearchFilter): GlobalSearchHit[] {
    return searchAllFold(this.load(asOf), query, asOf, filter);
  }

  refineHypothesis(input: {
    investigationId: string;
    hypothesisId: string;
    falsificationCriteria?: string | undefined;
    supportClaimIds?: string[] | undefined;
  }): void {
    this.requireInvestigation(input.investigationId);
    const dossier = this.readInvestigation(input.investigationId);
    if (!dossier?.hypotheses.some((item) => item.id === input.hypothesisId)) {
      throw new StoreError("not_found", "Hypothesis not found.");
    }
    const operationId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(operationId, input.investigationId, "hypothesis.refine", "completed", `Refined ${input.hypothesisId.slice(0, 8)}`, null, recordedAt);
      this.append({
        id: this.id(),
        streamId: input.hypothesisId,
        type: "hypothesis.refined",
        payload: {
          investigationId: input.investigationId,
          hypothesisId: input.hypothesisId,
          falsificationCriteria: input.falsificationCriteria ?? "",
          supportClaimIds: input.supportClaimIds ?? [],
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
  }

  scheduleFrontier(input: { investigationId: string; intervalHours?: number }): { scheduleId: string; nextDueAt: string } {
    this.requireInvestigation(input.investigationId);
    const intervalHours = input.intervalHours ?? 24;
    if (!Number.isFinite(intervalHours) || intervalHours < MIN_FRONTIER_INTERVAL_HOURS || intervalHours > MAX_FRONTIER_INTERVAL_HOURS) {
      throw new StoreError("bad_request", `The revisit interval must be between ${MIN_FRONTIER_INTERVAL_HOURS} and ${MAX_FRONTIER_INTERVAL_HOURS} hours; got ${intervalHours}.`);
    }
    const scheduleId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    const nextDueAt = new Date(Date.now() + intervalHours * 3_600_000).toISOString();
    this.tx(() => {
      this.appendOperation(
        operationId,
        input.investigationId,
        "frontier.scheduled",
        "completed",
        `Next revisit due ${nextDueAt.slice(0, 16).replace("T", " ")}`,
        null,
        recordedAt,
      );
      this.append({
        id: scheduleId,
        streamId: input.investigationId,
        type: "investigation.frontier_scheduled",
        payload: { investigationId: input.investigationId, intervalHours, nextDueAt },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { scheduleId, nextDueAt };
  }

  /** Records the execution contract for autonomous work. The previous policy stays in the log. */
  setFrontierPolicy(input: {
    investigationId: string;
    autoFetch?: boolean | undefined;
    autoBurrow?: boolean | undefined;
    allowedHosts?: string[] | undefined;
    maxTurnsPerPass?: number | undefined;
  }): { policyId: string } {
    this.requireInvestigation(input.investigationId);
    const current = this.readInvestigation(input.investigationId)!.frontierPolicy;
    const next = {
      autoFetch: input.autoFetch ?? current.autoFetch,
      autoBurrow: input.autoBurrow ?? current.autoBurrow,
      allowedHosts: (input.allowedHosts ?? current.allowedHosts).map((host) => host.trim().toLowerCase()).filter(Boolean),
      maxTurnsPerPass: Math.max(1, Math.min(200, Math.floor(input.maxTurnsPerPass ?? current.maxTurnsPerPass))),
    };
    const policyId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    this.tx(() => {
      this.appendOperation(
        operationId,
        input.investigationId,
        "frontier.policy",
        "completed",
        `Policy: fetch ${next.autoFetch ? "auto" : "ask"}, burrow ${next.autoBurrow ? "auto" : "ask"}, hosts ${next.allowedHosts.length ? next.allowedHosts.join(",") : "any"}, ${next.maxTurnsPerPass} turns/pass`,
        null,
        recordedAt,
      );
      this.append({
        id: policyId,
        streamId: input.investigationId,
        type: "investigation.policy_set",
        payload: { investigationId: input.investigationId, ...next },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { policyId };
  }

  addWatch(input: { investigationId: string; subjectId: string; label?: string | undefined }): { watchId: string } {
    this.requireInvestigation(input.investigationId);
    const dossier = this.readInvestigation(input.investigationId);
    const claim = dossier?.claims.find((item) => item.id === input.subjectId);
    const entity = dossier?.entities.find((item) => item.id === input.subjectId);
    const artifact = dossier?.artifacts.find((item) => item.id === input.subjectId);
    const derivedLabel = claim ? claim.text.slice(0, 80) : entity ? entity.name : artifact ? artifact.title : null;
    if (derivedLabel === null) throw new StoreError("bad_request", "Subject is not in this dossier.");
    const watchId = this.id();
    const operationId = this.id();
    const recordedAt = this.now();
    const label = input.label?.trim() || derivedLabel;
    this.tx(() => {
      this.appendOperation(operationId, input.investigationId, "frontier.watch", "completed", `Watch ${label}`, null, recordedAt);
      this.append({
        id: watchId,
        streamId: watchId,
        type: "investigation.watch_added",
        payload: {
          investigationId: input.investigationId,
          subjectId: input.subjectId,
          label,
        },
        validFrom: null,
        validTo: null,
        recordedAt,
        causedBy: operationId,
        supersedes: null,
      });
    });
    return { watchId };
  }

  readBlob(sha256: string): Buffer | null {
    if (!/^[a-f0-9]{64}$/.test(sha256)) return null;
    const blobPath = path.join(this.blobDir, sha256);
    if (!existsSync(blobPath)) return null;
    return readFileSync(blobPath);
  }

  private appendOperation(
    operationId: string,
    investigationId: string,
    kind: string,
    status: string,
    summary: string,
    artifactId: string | null,
    recordedAt: string,
  ): void {
    this.append({
      id: operationId,
      streamId: operationId,
      type: "operation.recorded",
      payload: { investigationId, kind, status, summary, artifactId },
      validFrom: null,
      validTo: null,
      recordedAt,
      causedBy: null,
      supersedes: null,
    });
  }

  /** Ledger operations spent and the cap, so a multi-step write can be refused before it starts. */
  budget(investigationId: string): { used: number; limit: number } {
    const investigation = this.listInvestigations().find((item) => item.id === investigationId);
    const limit = investigation?.toolCallLimit ?? DEFAULT_TOOL_CALL_LIMIT;
    const used = this.load().filter(
      (event) => event.type === "operation.recorded" && event.payload["investigationId"] === investigationId,
    ).length;
    return { used, limit };
  }

  private assertBudget(investigationId: string): void {
    const { used, limit } = this.budget(investigationId);
    if (used >= limit) {
      throw new StoreError("bad_request", `Tool-call budget is exhausted (${used}/${limit} operations). Raise the budget to continue.`);
    }
  }

  private requireInvestigation(investigationId: string): void {
    const exists = this.listInvestigations().some((item) => item.id === investigationId);
    if (!exists) throw new StoreError("not_found", "Investigation not found.");
  }

  /** The artifact already holding these bytes, including one that is tombstoned: a re-drop must not file a second copy. */
  private findArtifact(investigationId: string, sha256: string): { id: string; tombstoned: boolean } | null {
    const dossier = this.readInvestigation(investigationId);
    const visible = dossier?.artifacts.find((artifact) => artifact.sha256 === sha256);
    if (visible) return { id: visible.id, tombstoned: false };
    const preserved = this.load().find(
      (event) =>
        event.type === "artifact.preserved" &&
        event.payload["investigationId"] === investigationId &&
        event.payload["sha256"] === sha256,
    );
    return preserved ? { id: preserved.streamId, tombstoned: true } : null;
  }

  private load(asOf?: AsOf): StoredEvent[] {
    const recordedAt = asOf?.recordedAt ?? null;
    const rows = this.db
      .prepare(
        `SELECT id, seq, stream_id, type, payload, valid_from, valid_to, recorded_at, caused_by, supersedes
         FROM events
         WHERE (? IS NULL OR recorded_at <= ?)
         ORDER BY seq ASC`,
      )
      .all(recordedAt, recordedAt) as EventRow[];
    return rows.map(toEvent);
  }

  private tx(fn: () => void): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private append(event: Omit<StoredEvent, "seq">): void {
    const row = this.db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM events").get() as { seq: number };
    const seq = row.seq + 1;
    this.db
      .prepare(
        `INSERT INTO events
          (id, seq, stream_id, type, payload, valid_from, valid_to, recorded_at, caused_by, supersedes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.id,
        seq,
        event.streamId,
        event.type,
        JSON.stringify(event.payload),
        event.validFrom,
        event.validTo,
        event.recordedAt,
        event.causedBy,
        event.supersedes,
      );
  }
}

function toEvent(row: EventRow): StoredEvent {
  return {
    id: row.id,
    seq: row.seq,
    streamId: row.stream_id,
    type: row.type as EventType,
    payload: JSON.parse(row.payload) as Record<string, unknown>,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    recordedAt: row.recorded_at,
    causedBy: row.caused_by,
    supersedes: row.supersedes,
  };
}

function belongsToInvestigation(event: StoredEvent, investigationId: string): boolean {
  // These carry the investigation as their stream, not in the payload.
  if (event.type === "investigation.opened" || event.type === "investigation.retitled" || event.type === "investigation.budget_raised") {
    return event.streamId === investigationId;
  }
  return event.payload["investigationId"] === investigationId;
}

function samePair(a: string, b: string, c: string, d: string): boolean {
  return (a === c && b === d) || (a === d && b === c);
}

export function openStore(options: StoreOptions): EvidenceStore {
  return EvidenceStore.open(options);
}
