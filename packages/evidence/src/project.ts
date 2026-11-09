import { classifyClaim } from "./epistemic.js";
import type {
  Artifact,
  AsOf,
  Claim,
  Dossier,
  Entity,
  GraphEdge,
  GraphNode,
  IdentityCandidate,
  Investigation,
  Operation,
  Relationship,
  SearchHit,
  StoredEvent,
} from "./types.js";

type Fold = {
  investigations: Map<string, Investigation>;
  artifacts: Map<string, Artifact>;
  entities: Map<string, Entity>;
  claims: Map<string, Omit<Claim, "entityIds" | "epistemic"> & { entityIds: string[] }>;
  relationships: Relationship[];
  operations: Operation[];
  contradictions: { id: string; investigationId: string; claimId: string; otherClaimId: string }[];
};

export function visibleAt(event: StoredEvent, asOf: AsOf | undefined): boolean {
  if (!asOf?.validTime) return true;
  if (event.validFrom && event.validFrom > asOf.validTime) return false;
  if (event.validTo && event.validTo <= asOf.validTime) return false;
  return true;
}

export function project(events: StoredEvent[], asOf?: AsOf): Fold {
  const fold: Fold = {
    investigations: new Map(),
    artifacts: new Map(),
    entities: new Map(),
    claims: new Map(),
    relationships: [],
    operations: [],
    contradictions: [],
  };

  for (const event of events) {
    if (!visibleAt(event, asOf)) continue;
    apply(fold, event);
  }

  for (const claim of fold.claims.values()) {
    claim.entityIds = fold.relationships
      .filter((rel) => rel.kind === "mentions" && rel.fromId === claim.id)
      .map((rel) => rel.toId);
  }

  return fold;
}

export function dossierFrom(events: StoredEvent[], investigationId: string, asOf?: AsOf): Dossier | null {
  const fold = project(events, asOf);
  const investigation = fold.investigations.get(investigationId);
  if (!investigation) return null;

  const artifacts = [...fold.artifacts.values()].filter((item) => item.investigationId === investigationId);
  const entities = [...fold.entities.values()].filter((item) => item.investigationId === investigationId);
  const relationships = fold.relationships.filter((item) => item.investigationId === investigationId);
  const operations = fold.operations.filter((item) => item.investigationId === investigationId);
  const bareClaims = [...fold.claims.values()].filter((item) => item.investigationId === investigationId);
  const contradictions = fold.contradictions.filter((item) => item.investigationId === investigationId);
  const visibleClaimIds = new Set(bareClaims.map((claim) => claim.id));
  const activeContradictions = contradictions.filter(
    (item) => visibleClaimIds.has(item.claimId) && visibleClaimIds.has(item.otherClaimId),
  );

  const claims: Claim[] = bareClaims.map((claim) => ({
    ...claim,
    epistemic: classifyClaim(
      { id: claim.id, text: claim.text, artifactId: claim.artifactId },
      {
        claims: bareClaims.map((item) => ({ id: item.id, text: item.text, artifactId: item.artifactId })),
        contradictions: activeContradictions,
      },
    ),
  }));

  const artifactIds = new Set(artifacts.map((item) => item.id));
  const entityIds = new Set(entities.map((item) => item.id));
  const claimIds = new Set(claims.map((item) => item.id));

  const nodes: GraphNode[] = [
    ...artifacts.map((item) => ({ id: item.id, kind: "artifact" as const, label: item.title })),
    ...claims.map((item) => ({ id: item.id, kind: "claim" as const, label: clip(item.text, 72) })),
    ...entities.map((item) => ({ id: item.id, kind: "entity" as const, label: item.name })),
  ];

  const edges: GraphEdge[] = relationships
    .filter((rel) => claimIds.has(rel.fromId) && (artifactIds.has(rel.toId) || entityIds.has(rel.toId)))
    .map((rel) => ({ id: rel.id, from: rel.fromId, to: rel.toId, kind: rel.kind }));

  for (const link of activeContradictions) {
    edges.push({
      id: link.id,
      from: link.claimId,
      to: link.otherClaimId,
      kind: "contradicts",
    });
  }

  return {
    investigation,
    artifacts,
    entities,
    claims,
    relationships,
    operations,
    identityCandidates: candidates(entities),
    graph: { nodes, edges },
    eventCount: events.length,
  };
}

export function searchFold(events: StoredEvent[], investigationId: string, query: string, asOf?: AsOf): SearchHit[] {
  const dossier = dossierFrom(events, investigationId, asOf);
  if (!dossier) return [];
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits: SearchHit[] = [];

  for (const artifact of dossier.artifacts) {
    const hay = `${artifact.title}\n${artifact.text ?? ""}`.toLowerCase();
    const at = hay.indexOf(needle);
    if (at === -1) continue;
    hits.push({
      kind: "artifact",
      id: artifact.id,
      label: artifact.title,
      snippet: snippet(artifact.text ?? artifact.title, needle),
      artifactId: artifact.id,
    });
  }

  for (const entity of dossier.entities) {
    if (!entity.name.toLowerCase().includes(needle)) continue;
    hits.push({
      kind: "entity",
      id: entity.id,
      label: entity.name,
      snippet: entity.kind,
      artifactId: entity.artifactId,
    });
  }

  for (const claim of dossier.claims) {
    if (!claim.text.toLowerCase().includes(needle)) continue;
    hits.push({
      kind: "claim",
      id: claim.id,
      label: clip(claim.text, 140),
      snippet: snippet(claim.text, needle),
      artifactId: claim.artifactId,
    });
  }

  return hits;
}

function apply(fold: Fold, event: StoredEvent): void {
  const payload = event.payload;
  switch (event.type) {
    case "investigation.opened": {
      fold.investigations.set(event.streamId, {
        id: event.streamId,
        title: stringField(payload, "title") || "Untitled investigation",
        openedAt: event.recordedAt,
      });
      return;
    }
    case "investigation.retitled": {
      const current = fold.investigations.get(event.streamId);
      if (!current) return;
      const title = stringField(payload, "title");
      if (title) current.title = title;
      return;
    }
    case "artifact.preserved": {
      const investigationId = stringField(payload, "investigationId");
      fold.artifacts.set(event.streamId, {
        id: event.streamId,
        investigationId,
        title: stringField(payload, "title") || "Untitled fragment",
        mediaType: stringField(payload, "mediaType") || "application/octet-stream",
        sha256: stringField(payload, "sha256"),
        byteLength: numberField(payload, "byteLength"),
        text: payload["text"] === null ? null : stringField(payload, "text"),
        filename: payload["filename"] === null ? null : stringField(payload, "filename") || null,
        validFrom: event.validFrom,
        recordedAt: event.recordedAt,
      });
      return;
    }
    case "entity.noted": {
      fold.entities.set(event.streamId, {
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        name: stringField(payload, "name"),
        kind: stringField(payload, "kind") || "name",
        artifactId: stringField(payload, "artifactId"),
        start: numberField(payload, "start"),
        end: numberField(payload, "end"),
      });
      return;
    }
    case "claim.asserted": {
      fold.claims.set(event.streamId, {
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        text: stringField(payload, "text"),
        artifactId: stringField(payload, "artifactId"),
        start: numberField(payload, "start"),
        end: numberField(payload, "end"),
        entityIds: [],
        validFrom: event.validFrom,
      });
      return;
    }
    case "relationship.linked": {
      fold.relationships.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        fromId: stringField(payload, "fromId"),
        toId: stringField(payload, "toId"),
        kind: stringField(payload, "kind"),
      });
      return;
    }
    case "contradiction.recorded": {
      fold.contradictions.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        claimId: stringField(payload, "claimId"),
        otherClaimId: stringField(payload, "otherClaimId"),
      });
      return;
    }
    case "operation.recorded": {
      fold.operations.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        kind: stringField(payload, "kind"),
        status: stringField(payload, "status"),
        summary: stringField(payload, "summary"),
        artifactId: payload["artifactId"] === null ? null : stringField(payload, "artifactId") || null,
        recordedAt: event.recordedAt,
      });
      return;
    }
    default:
      return;
  }
}

function candidates(entities: Entity[]): IdentityCandidate[] {
  const groups = new Map<string, Entity[]>();
  for (const entity of entities) {
    const key = entity.name.toLowerCase();
    const list = groups.get(key) ?? [];
    list.push(entity);
    groups.set(key, list);
  }
  const found: IdentityCandidate[] = [];
  for (const group of groups.values()) {
    const artifactIds = [...new Set(group.map((entity) => entity.artifactId))];
    if (artifactIds.length < 2) continue;
    const first = group[0];
    if (!first) continue;
    found.push({
      label: first.name,
      entityIds: group.map((entity) => entity.id),
      artifactIds,
    });
  }
  return found;
}

function snippet(text: string, needle: string): string {
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return clip(text, 140);
  const start = Math.max(0, at - 40);
  const end = Math.min(text.length, at + needle.length + 60);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).replace(/\s+/g, " ")}${suffix}`;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1)}…`;
}

function stringField(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return typeof value === "string" ? value : "";
}

function numberField(payload: Record<string, unknown>, key: string): number {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
