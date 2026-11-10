import { classifyClaim, normalizeProposition } from "./epistemic.js";
import { analyzeGraph } from "./graph.js";
import { assessCitations, sourceGroups } from "./lineage.js";
import { buildRanker } from "./rank.js";
import type { MatchGrade } from "./rank.js";
import { DEFAULT_FRONTIER_POLICY } from "./types.js";
import type {
  Artifact,
  AsOf,
  Claim,
  Dossier,
  Echo,
  Entity,
  GraphEdge,
  GraphNode,
  AgentCampaign,
  Briefing,
  FrontierPolicy,
  FrontierSchedule,
  Opportunity,
  GlobalSearchHit,
  Hypothesis,
  IdentityCandidate,
  IdentityMerge,
  Investigation,
  OpenQuestion,
  Operation,
  Relationship,
  SearchFilter,
  SearchHit,
  StoredEvent,
  Tombstone,
  WatchTarget,
} from "./types.js";

type MergeState = IdentityMerge & { investigationId: string; active: boolean };

type Fold = {
  investigations: Map<string, Investigation>;
  artifacts: Map<string, Artifact>;
  entities: Map<string, Entity>;
  claims: Map<string, Omit<Claim, "entityIds" | "epistemic" | "locator"> & { entityIds: string[] }>;
  relationships: Relationship[];
  operations: Operation[];
  hypotheses: Hypothesis[];
  watches: WatchTarget[];
  frontierSchedules: Map<string, FrontierSchedule>;
  policies: Map<string, FrontierPolicy>;
  briefings: Briefing[];
  campaigns: AgentCampaign[];
  contradictions: { id: string; investigationId: string; claimId: string; otherClaimId: string }[];
  hidden: Set<string>;
  /** Tombstones in force, by target. A restore removes the entry; a later tombstone puts it back. */
  tombstoneMarks: Map<string, { investigationId: string; targetKind: Tombstone["targetKind"]; recordedAt: string }>;
  /** The same tombstones with what they hid, resolved while the hidden records are still in the fold. */
  tombstones: (Tombstone & { investigationId: string })[];
  merges: MergeState[];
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
    hypotheses: [],
    watches: [],
    frontierSchedules: new Map(),
    policies: new Map(),
    briefings: [],
    campaigns: [],
    contradictions: [],
    hidden: new Set(),
    tombstoneMarks: new Map(),
    tombstones: [],
    merges: [],
  };

  for (const event of events) {
    if (!visibleAt(event, asOf)) continue;
    apply(fold, event);
  }

  // What each tombstone hid is named here, before the hidden records leave the fold.
  for (const [targetId, mark] of fold.tombstoneMarks) {
    const artifact = fold.artifacts.get(targetId);
    const claim = fold.claims.get(targetId);
    const entity = fold.entities.get(targetId);
    const readFrom = (item: { artifactId: string }) => item.artifactId === targetId;
    fold.tombstones.push({
      targetId,
      targetKind: mark.targetKind,
      investigationId: mark.investigationId,
      label: artifact?.title ?? (claim ? clip(claim.text, 200) : undefined) ?? entity?.name ?? targetId,
      recordedAt: mark.recordedAt,
      hides: artifact
        ? { claims: [...fold.claims.values()].filter(readFrom).length, entities: [...fold.entities.values()].filter(readFrom).length }
        : { claims: 0, entities: 0 },
    });
  }

  // A tombstoned artifact takes what was read from it out of view too: a claim or entity cannot
  // stay anchored to a source that is no longer in the dossier. Restoring the artifact brings them back.
  for (const claim of fold.claims.values()) if (fold.hidden.has(claim.artifactId)) fold.hidden.add(claim.id);
  for (const entity of fold.entities.values()) if (fold.hidden.has(entity.artifactId)) fold.hidden.add(entity.id);
  for (const id of fold.hidden) {
    fold.artifacts.delete(id);
    fold.entities.delete(id);
    fold.claims.delete(id);
  }
  fold.relationships = fold.relationships.filter((rel) => !fold.hidden.has(rel.fromId) && !fold.hidden.has(rel.toId));
  fold.contradictions = fold.contradictions.filter(
    (item) => !fold.hidden.has(item.claimId) && !fold.hidden.has(item.otherClaimId),
  );

  for (const claim of fold.claims.values()) {
    claim.entityIds = fold.relationships
      .filter((rel) => rel.kind === "mentions" && rel.fromId === claim.id)
      .map((rel) => rel.toId);
  }

  return fold;
}

/**
 * A human-readable source location derived from the anchor offset: `row N` for
 * tabular artifacts, `line N` for everything else with text. Pages are not known
 * for PDFs yet, so a PDF claim carries its line in the extracted text.
 */
export function locatorFor(artifact: { text: string | null; mediaType: string } | undefined, start: number): string | null {
  if (!artifact?.text || start < 0 || start > artifact.text.length) return null;
  let line = 1;
  for (let index = 0; index < start; index += 1) if (artifact.text.charCodeAt(index) === 10) line += 1;
  if (artifact.mediaType === "text/csv" || artifact.mediaType === "text/tab-separated-values") return `row ${line}`;
  if (artifact.mediaType === "application/json") {
    // Structured records are one leaf per line, `$.path = value`; the path is the locator.
    const lineStart = artifact.text.lastIndexOf("\n", start - 1) + 1;
    const lineEnd = artifact.text.indexOf("\n", start);
    const content = artifact.text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd);
    const path = content.split(" = ")[0];
    if (path?.startsWith("$")) return `path ${path}`;
  }
  return `line ${line}`;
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

  const activeMerges = fold.merges.filter((merge) => merge.active && merge.investigationId === investigationId);
  const identityCandidates = candidates(entities, activeMerges);

  const artifactText = new Map(artifacts.map((artifact) => [artifact.id, artifact] as const));
  const sourceOf = lineageOf(artifacts, relationships);
  const claims: Claim[] = bareClaims.map((claim) => ({
    ...claim,
    locator: locatorFor(artifactText.get(claim.artifactId), claim.start),
    epistemic: classifyClaim(
      { id: claim.id, text: claim.text, artifactId: claim.artifactId },
      {
        claims: bareClaims.map((item) => ({ id: item.id, text: item.text, artifactId: item.artifactId })),
        contradictions: activeContradictions,
        sourceOf,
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
    .filter((rel) => {
      if (rel.kind === "cites" || rel.kind === "supersedes") return artifactIds.has(rel.fromId) && artifactIds.has(rel.toId);
      return claimIds.has(rel.fromId) && (artifactIds.has(rel.toId) || entityIds.has(rel.toId));
    })
    .map((rel) => ({ id: rel.id, from: rel.fromId, to: rel.toId, kind: rel.kind }));

  for (const link of activeContradictions) {
    edges.push({
      id: link.id,
      from: link.claimId,
      to: link.otherClaimId,
      kind: "contradicts",
    });
  }

  for (const merge of activeMerges) {
    const [first, ...rest] = merge.entityIds;
    if (!first) continue;
    for (const other of rest) {
      if (!entityIds.has(first) || !entityIds.has(other)) continue;
      edges.push({ id: `${merge.id}:${other}`, from: first, to: other, kind: "same_as" });
    }
  }

  const cites = relationships
    .filter((rel) => rel.kind === "cites")
    .map((rel) => ({ fromId: rel.fromId, toId: rel.toId }));

  const watches = fold.watches.filter((item) => item.investigationId === investigationId);
  const openQuestions = questions(claims, identityCandidates, artifacts, new Set(activeMerges.flatMap((merge) => merge.entityIds)));
  const echoes = echoesFor(fold, investigationId, { artifacts, entities, claims });
  const agentCampaigns = fold.campaigns.filter((item) => item.investigationId === investigationId);
  const frontierPolicy: FrontierPolicy = fold.policies.get(investigationId) ?? {
    investigationId,
    ...DEFAULT_FRONTIER_POLICY,
    recordedAt: investigation.openedAt,
  };

  return {
    investigation,
    artifacts,
    entities,
    claims,
    tombstones: fold.tombstones.filter((item) => item.investigationId === investigationId).map(({ investigationId: _owner, ...tombstone }) => tombstone),
    relationships,
    operations,
    hypotheses: fold.hypotheses.filter((item) => item.investigationId === investigationId),
    watches,
    frontierSchedule: fold.frontierSchedules.get(investigationId) ?? null,
    frontierPolicy,
    opportunities: rankOpportunities({ artifacts, entities, claims, watches, openQuestions, echoes, agentCampaigns, frontierPolicy }),
    briefings: fold.briefings.filter((item) => item.investigationId === investigationId),
    agentCampaigns,
    identityCandidates,
    identityMerges: activeMerges.map((merge) => ({ id: merge.id, label: merge.label, entityIds: merge.entityIds })),
    openQuestions,
    citation: assessCitations(
      artifacts.map((artifact) => artifact.id),
      cites,
    ),
    echoes,
    graph: { nodes, edges, analytics: analyzeGraph(nodes, edges) },
    eventCount: events.length,
  };
}

const OPPORTUNITY_COOLDOWN_MS = 6 * 3_600_000;

/** Whether the policy's host list covers this URL: an empty list means any host, an entry covers its subdomains. */
export function policyAllowsHost(policy: Pick<FrontierPolicy, "allowedHosts">, url: string): boolean {
  if (policy.allowedHosts.length === 0) return true;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return policy.allowedHosts.some((allowed) => host === allowed.toLowerCase() || host.endsWith(`.${allowed.toLowerCase()}`));
  } catch {
    return false;
  }
}

/**
 * Research opportunity ranking. Score = expected information gain of the kind of
 * work, minus a novelty penalty when the subject was campaigned recently, plus a
 * small staleness bonus. The policy decides whether each item runs unasked.
 */
export function rankOpportunities(
  input: {
    artifacts: Artifact[];
    entities: Entity[];
    claims: Claim[];
    watches: WatchTarget[];
    openQuestions: OpenQuestion[];
    echoes: Echo[];
    agentCampaigns: AgentCampaign[];
    frontierPolicy: FrontierPolicy;
  },
  now = Date.now(),
): Opportunity[] {
  const policy = input.frontierPolicy;
  const lastCampaign = new Map<string, number>();
  for (const campaign of input.agentCampaigns) {
    const at = Date.parse(campaign.recordedAt);
    lastCampaign.set(campaign.subjectId, Math.max(lastCampaign.get(campaign.subjectId) ?? 0, at));
  }
  const hostAllowed = (url: string) => policyAllowsHost(policy, url);
  const items: Opportunity[] = [];
  const add = (item: Omit<Opportunity, "score" | "reasons" | "automatic"> & { base: number; reasons: string[] }) => {
    const reasons = [...item.reasons];
    let score = item.base;
    const last = lastCampaign.get(item.target ?? item.subjectId);
    if (last !== undefined && now - last < OPPORTUNITY_COOLDOWN_MS) {
      score -= 40;
      reasons.push("campaigned in the last 6h");
    } else if (last !== undefined) {
      const stale = Math.min(20, Math.floor((now - last) / 86_400_000));
      if (stale > 0) {
        score += stale;
        reasons.push(`${stale} day${stale === 1 ? "" : "s"} since the last campaign`);
      }
    } else {
      score += 5;
      reasons.push("never campaigned");
    }
    const isFetch = item.kind === "change_check" || item.kind === "missing_source";
    let automatic = isFetch ? policy.autoFetch : policy.autoBurrow;
    if (isFetch && item.target && !hostAllowed(item.target)) {
      automatic = false;
      reasons.push("host not in the authorized list");
    }
    if (!automatic && !reasons.some((reason) => reason.startsWith("host"))) reasons.push(isFetch ? "fetching requires approval" : "burrowing requires approval");
    items.push({ kind: item.kind, subjectId: item.subjectId, target: item.target, label: item.label, objective: item.objective, score, reasons, automatic });
  };

  // A watch outlives its subject on the ledger. One whose subject is tombstoned is not work:
  // there is nothing in the dossier to burrow, and it comes back when the subject is restored.
  const watchable = new Set([...input.claims.map((item) => item.id), ...input.entities.map((item) => item.id)]);
  for (const watch of input.watches) {
    const artifact = input.artifacts.find((item) => item.id === watch.subjectId);
    if (!artifact && !watchable.has(watch.subjectId)) continue;
    if (artifact?.sourceUrl) {
      const dependent = input.claims.filter((claim) => claim.artifactId === artifact.id).length;
      add({
        kind: "change_check",
        subjectId: artifact.id,
        target: artifact.sourceUrl,
        label: artifact.title,
        objective: `Re-fetch ${artifact.sourceUrl} and compare with the held snapshot.`,
        base: 60 + Math.min(15, dependent * 3),
        reasons: [`watched source; ${dependent} claim${dependent === 1 ? "" : "s"} depend on it`],
      });
    } else if (!artifact) {
      add({
        kind: "watch",
        subjectId: watch.subjectId,
        target: null,
        label: watch.label,
        objective: `Watched subject: ${watch.label}. Look for anything new in the ledger that bears on it.`,
        base: 40,
        reasons: ["watched subject"],
      });
    }
  }
  for (const question of input.openQuestions) {
    if (question.kind === "missing_source" && question.target) {
      add({
        kind: "missing_source",
        subjectId: question.subjectId,
        target: question.target,
        label: question.target,
        objective: `Fetch and preserve ${question.target}; it is cited but not held.`,
        base: 80,
        reasons: ["one fetch closes the question"],
      });
    } else if (question.kind === "conflict") {
      add({
        kind: "conflict",
        subjectId: question.subjectId,
        target: null,
        label: question.text,
        objective: `Two anchored claims disagree: ${question.text} Find a third independent artifact or the earlier primary document. ${question.resolution}`,
        base: 70,
        reasons: ["anchored claims disagree; a third source settles it"],
      });
    } else if (question.kind !== "missing_source") {
      add({
        kind: "question",
        subjectId: question.subjectId,
        target: null,
        label: question.text,
        objective: `Open question (${question.kind}): ${question.text} ${question.resolution}`,
        base: question.kind === "identity" ? 30 : question.kind === "hypothetical" ? 20 : 35,
        reasons: [`${question.kind} question`],
      });
    }
  }
  for (const echo of input.echoes) {
    if (!echo.disagreement) continue;
    add({
      kind: "echo_disagreement",
      subjectId: echo.subjectId,
      target: null,
      label: echo.label,
      objective: `"${echo.label}" is ${echo.disagreement.here} here but ${echo.disagreement.there} in ${echo.otherInvestigationTitle}. Compare the evidence behind both and look for what one investigation holds that the other does not.`,
      base: 55,
      reasons: [`labeled ${echo.disagreement.there.replace(/_/g, " ")} in ${echo.otherInvestigationTitle}`],
    });
  }
  const seen = new Set<string>();
  return items
    .sort((a, b) => b.score - a.score)
    .filter((item) => {
      const key = `${item.kind}|${item.target ?? item.subjectId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

const ECHO_LIMIT = 120;

/**
 * Cross-investigation discovery over the same fold: identical bytes, the same
 * named subject, or the same proposition held in another investigation. A claim
 * echo also reports when the two investigations label it differently, because
 * that disagreement is itself a lead.
 */
export function echoesFor(
  fold: Fold,
  investigationId: string,
  here: { artifacts: Artifact[]; entities: Entity[]; claims: Claim[] },
): Echo[] {
  const echoes: Echo[] = [];
  const seen = new Set<string>();
  const push = (echo: Echo) => {
    const key = `${echo.kind}|${echo.label}|${echo.otherInvestigationId}`;
    if (seen.has(key) || echoes.length >= ECHO_LIMIT) return;
    seen.add(key);
    echoes.push(echo);
  };
  const others = [...fold.investigations.values()].filter((item) => item.id !== investigationId);
  if (others.length === 0) return echoes;

  const bySha = new Map(here.artifacts.map((artifact) => [artifact.sha256, artifact] as const));
  const byName = new Map<string, Entity>();
  for (const entity of here.entities) {
    const name = normalizeProposition(entity.name);
    if (name.length >= 4 && !byName.has(name)) byName.set(name, entity);
  }
  const byProposition = new Map<string, Claim>();
  for (const claim of here.claims) {
    const proposition = normalizeProposition(claim.text);
    if (!byProposition.has(proposition)) byProposition.set(proposition, claim);
  }

  for (const other of others) {
    for (const artifact of fold.artifacts.values()) {
      if (artifact.investigationId !== other.id) continue;
      const match = bySha.get(artifact.sha256);
      if (match) {
        push({
          kind: "artifact",
          label: `${match.title} (${artifact.sha256.slice(0, 12)})`,
          subjectId: match.id,
          otherInvestigationId: other.id,
          otherInvestigationTitle: other.title,
          otherId: artifact.id,
          disagreement: null,
        });
      }
    }
    for (const entity of fold.entities.values()) {
      if (entity.investigationId !== other.id) continue;
      const match = byName.get(normalizeProposition(entity.name));
      if (match) {
        push({
          kind: "entity",
          label: match.name,
          subjectId: match.id,
          otherInvestigationId: other.id,
          otherInvestigationTitle: other.title,
          otherId: entity.id,
          disagreement: null,
        });
      }
    }
    const otherClaims = [...fold.claims.values()].filter((claim) => claim.investigationId === other.id);
    if (otherClaims.length === 0) continue;
    const otherIds = new Set(otherClaims.map((claim) => claim.id));
    const otherContradictions = fold.contradictions.filter(
      (item) => item.investigationId === other.id && otherIds.has(item.claimId) && otherIds.has(item.otherClaimId),
    );
    const bare = otherClaims.map((item) => ({ id: item.id, text: item.text, artifactId: item.artifactId }));
    // The other investigation's label is derived the way its own dossier derives it, lineage included.
    const otherSourceOf = lineageOf(
      [...fold.artifacts.values()].filter((artifact) => artifact.investigationId === other.id),
      fold.relationships.filter((rel) => rel.investigationId === other.id),
    );
    for (const claim of otherClaims) {
      const match = byProposition.get(normalizeProposition(claim.text));
      if (!match) continue;
      const there = classifyClaim({ id: claim.id, text: claim.text, artifactId: claim.artifactId }, { claims: bare, contradictions: otherContradictions, sourceOf: otherSourceOf }).status;
      push({
        kind: "claim",
        label: match.text,
        subjectId: match.id,
        otherInvestigationId: other.id,
        otherInvestigationTitle: other.title,
        otherId: claim.id,
        disagreement: there === match.epistemic.status ? null : { here: match.epistemic.status, there },
      });
    }
  }
  return echoes;
}

export function searchFold(
  events: StoredEvent[],
  investigationId: string,
  query: string,
  asOf?: AsOf,
  filter?: SearchFilter,
): SearchHit[] {
  const dossier = dossierFrom(events, investigationId, asOf);
  if (!dossier) return [];
  const needle = query.trim().toLowerCase();
  const kind = filter?.kind ?? "";
  const status = filter?.status ?? "";
  const semantic = filter?.semantic === true;
  if (!needle && !kind && !status) return [];
  const allows = (hitKind: string) => !kind || kind === hitKind;

  type Candidate = Omit<SearchHit, "score" | "match" | "matched"> & { text: string };
  const candidates: Candidate[] = [];
  if (allows("artifact") && !status) {
    for (const artifact of dossier.artifacts) {
      candidates.push({
        kind: "artifact",
        id: artifact.id,
        label: artifact.title,
        snippet: "",
        artifactId: artifact.id,
        status: null,
        text: `${artifact.title}\n${artifact.text ?? ""}`,
      });
    }
  }
  if (allows("entity") && !status) {
    for (const entity of dossier.entities) {
      candidates.push({
        kind: "entity",
        id: entity.id,
        label: entity.name,
        snippet: entity.kind,
        artifactId: entity.artifactId,
        status: null,
        text: entity.name,
      });
    }
  }
  if (allows("claim")) {
    for (const claim of dossier.claims) {
      if (status && claim.epistemic.status !== status) continue;
      candidates.push({
        kind: "claim",
        id: claim.id,
        label: clip(claim.text, 140),
        snippet: "",
        artifactId: claim.artifactId,
        status: claim.epistemic.status,
        text: claim.text,
      });
    }
  }

  const finish = (candidate: Candidate, ranked?: { score: number; match: MatchGrade; matched: string[] }): SearchHit => {
    const { text, ...hit } = candidate;
    const focus = ranked?.match === "exact" ? needle : ranked?.matched[0] ?? needle;
    const body = candidate.kind === "artifact" ? text.slice(text.indexOf("\n") + 1) || candidate.label : text;
    return {
      ...hit,
      snippet: candidate.kind === "entity" ? candidate.snippet : snippet(body, focus || body),
      score: ranked?.score ?? 0,
      match: ranked?.match ?? "exact",
      matched: ranked?.matched ?? [],
    };
  };

  if (!needle) return candidates.map((candidate) => finish(candidate));
  const ranker = buildRanker(candidates, (candidate) => candidate.text);
  return ranker.query(needle, { semantic, limit: 120 }).map((ranked) => finish(ranked.item, ranked));
}

function apply(fold: Fold, event: StoredEvent): void {
  const payload = event.payload;
  switch (event.type) {
    case "investigation.opened": {
      fold.investigations.set(event.streamId, {
        id: event.streamId,
        title: stringField(payload, "title") || "Untitled investigation",
        openedAt: event.recordedAt,
        toolCallLimit: numberField(payload, "toolCallLimit") || 200,
      });
      return;
    }
    case "investigation.budget_raised": {
      const current = fold.investigations.get(event.streamId);
      const limit = numberField(payload, "toolCallLimit");
      if (current && limit > 0) current.toolCallLimit = limit;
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
        sourceUrl: stringField(payload, "sourceUrl") || null,
        acquiredBy: stringField(payload, "acquiredBy") || null,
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
    case "frontier.briefing": {
      const rawLines = Array.isArray(payload["lines"]) ? (payload["lines"] as unknown[]) : [];
      fold.briefings.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        title: stringField(payload, "title") || "Discovery briefing",
        lines: rawLines.flatMap((line) => {
          if (!line || typeof line !== "object") return [];
          const record = line as Record<string, unknown>;
          const text = stringField(record, "text");
          return text ? [{ text, subjectId: stringField(record, "subjectId") || null }] : [];
        }),
        actions: Array.isArray(payload["actions"]) ? (payload["actions"] as unknown[]).filter((item): item is string => typeof item === "string") : [],
        recordedAt: event.recordedAt,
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
    case "record.tombstoned": {
      const targetId = stringField(payload, "targetId");
      if (!targetId) return;
      fold.hidden.add(targetId);
      const kind = payload["targetKind"];
      fold.tombstoneMarks.set(targetId, {
        investigationId: stringField(payload, "investigationId"),
        targetKind: kind === "claim" || kind === "entity" ? kind : "artifact",
        recordedAt: event.recordedAt,
      });
      return;
    }
    case "record.restored": {
      const targetId = stringField(payload, "targetId");
      if (!targetId) return;
      fold.hidden.delete(targetId);
      fold.tombstoneMarks.delete(targetId);
      return;
    }
    case "identity.merged": {
      const entityIds = Array.isArray(payload["entityIds"])
        ? payload["entityIds"].filter((item): item is string => typeof item === "string")
        : [];
      fold.merges.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        label: stringField(payload, "label"),
        entityIds,
        active: true,
      });
      return;
    }
    case "agent.campaign.recorded": {
      const traces = Array.isArray(payload["traces"]) ? payload["traces"] : [];
      const branches = Array.isArray(payload["branches"]) ? payload["branches"] : [];
      const outcome = payload["outcome"];
      fold.campaigns.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        kind: payload["kind"] === "tribunal" || payload["kind"] === "frontier" ? payload["kind"] : "burrow",
        subjectId: stringField(payload, "subjectId"),
        objective: stringField(payload, "objective") || null,
        traces: traces.filter((item): item is AgentCampaign["traces"][number] => traceShape(item)),
        branches: branches.filter((item): item is AgentCampaign["branches"][number] => branchShape(item)),
        outcome:
          outcome && typeof outcome === "object"
            ? {
                claims: numberField(outcome as Record<string, unknown>, "claims"),
                hypotheses: numberField(outcome as Record<string, unknown>, "hypotheses"),
                artifacts: numberField(outcome as Record<string, unknown>, "artifacts"),
                openQuestions: numberField(outcome as Record<string, unknown>, "openQuestions"),
                contradictions: numberField(outcome as Record<string, unknown>, "contradictions"),
              }
            : null,
        recordedAt: event.recordedAt,
      });
      return;
    }
    case "hypothesis.proposed": {
      const kind = stringField(payload, "kind");
      fold.hypotheses.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        text: stringField(payload, "text"),
        subjectId: payload["subjectId"] === null ? null : stringField(payload, "subjectId") || null,
        author: stringField(payload, "author") || "agent",
        kind: kind === "gap" || kind === "finding" ? kind : "inference",
        falsificationCriteria: "",
        supportClaimIds: [],
        recordedAt: event.recordedAt,
      });
      return;
    }
    case "hypothesis.refined": {
      const hypothesis = fold.hypotheses.find((item) => item.id === stringField(payload, "hypothesisId"));
      if (!hypothesis) return;
      if (typeof payload["falsificationCriteria"] === "string") {
        hypothesis.falsificationCriteria = payload["falsificationCriteria"];
      }
      if (Array.isArray(payload["supportClaimIds"])) {
        hypothesis.supportClaimIds = payload["supportClaimIds"].filter((item): item is string => typeof item === "string");
      }
      return;
    }
    case "investigation.watch_added": {
      fold.watches.push({
        id: event.streamId,
        investigationId: stringField(payload, "investigationId"),
        subjectId: stringField(payload, "subjectId"),
        label: stringField(payload, "label") || stringField(payload, "subjectId"),
        recordedAt: event.recordedAt,
      });
      return;
    }
    case "investigation.frontier_scheduled": {
      const investigationId = stringField(payload, "investigationId");
      fold.frontierSchedules.set(investigationId, {
        investigationId,
        intervalHours: numberField(payload, "intervalHours") || 24,
        nextDueAt: stringField(payload, "nextDueAt"),
        recordedAt: event.recordedAt,
      });
      return;
    }
    case "investigation.policy_set": {
      const investigationId = stringField(payload, "investigationId");
      const hosts = Array.isArray(payload["allowedHosts"]) ? (payload["allowedHosts"] as unknown[]) : [];
      fold.policies.set(investigationId, {
        investigationId,
        autoFetch: payload["autoFetch"] !== false,
        autoBurrow: payload["autoBurrow"] !== false,
        allowedHosts: hosts.filter((host): host is string => typeof host === "string" && host.length > 0),
        maxTurnsPerPass: numberField(payload, "maxTurnsPerPass") || DEFAULT_FRONTIER_POLICY.maxTurnsPerPass,
        recordedAt: event.recordedAt,
      });
      return;
    }
    case "identity.split": {
      const merge = fold.merges.find((item) => item.id === stringField(payload, "mergeEventId"));
      if (merge) merge.active = false;
      return;
    }
    default:
      return;
  }
}

function candidates(entities: Entity[], merges: MergeState[]): IdentityCandidate[] {
  const merged = new Set(merges.filter((merge) => merge.active).flatMap((merge) => merge.entityIds));
  const groups = new Map<string, Entity[]>();
  for (const entity of entities) {
    const key = entity.name.toLowerCase();
    const list = groups.get(key) ?? [];
    list.push(entity);
    groups.set(key, list);
  }
  const found: IdentityCandidate[] = [];
  for (const group of groups.values()) {
    // A name is settled only while every mention of it is inside a recorded merge. A mention filed
    // after the merge reopens it, listed with the merged mentions so one merge can cover them all.
    if (group.every((entity) => merged.has(entity.id))) continue;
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

function questions(claims: Claim[], identityCandidates: IdentityCandidate[], artifacts: Artifact[], mergedEntityIds: Set<string>): OpenQuestion[] {
  const found: OpenQuestion[] = [];
  const byId = new Map(claims.map((claim) => [claim.id, claim]));
  const pairs = new Set<string>();

  for (const claim of claims) {
    const kind = claim.epistemic.status;
    if (kind === "hypothetical") {
      found.push({
        id: `question-${claim.id}`,
        kind,
        text: claim.text,
        subjectId: claim.id,
        target: null,
        resolution: "A preserved source that states this would anchor it.",
      });
      continue;
    }
    if (kind !== "contested" && kind !== "contradicted") continue;
    for (const otherId of claim.epistemic.contradictingClaimIds) {
      const key = [claim.id, otherId].sort().join(":");
      if (pairs.has(key)) continue;
      pairs.add(key);
      const other = byId.get(otherId);
      found.push({
        id: `conflict-${key}`,
        kind: "conflict",
        text: `"${clip(claim.text, 90)}" disagrees with "${clip(other?.text ?? otherId, 90)}".`,
        subjectId: claim.id,
        target: otherId,
        resolution: "A third artifact with no shared source, or the earlier primary document, would settle which side holds.",
      });
    }
    if (claim.epistemic.contradictingClaimIds.length === 0) {
      found.push({
        id: `question-${claim.id}`,
        kind,
        text: claim.text,
        subjectId: claim.id,
        target: null,
        resolution: "Locate the contradicting source and compare provenance.",
      });
    }
  }

  for (const candidate of identityCandidates) {
    const outside = candidate.entityIds.filter((id) => !mergedEntityIds.has(id));
    const subjectId = outside[0];
    if (!subjectId) continue;
    found.push({
      id: `question-${candidate.label.toLowerCase()}`,
      kind: "identity",
      text:
        outside.length === candidate.entityIds.length
          ? `${candidate.label} appears in ${candidate.artifactIds.length} fragments and has not been merged.`
          : `${candidate.label} appears in ${candidate.artifactIds.length} fragments; ${outside.length} mention${outside.length === 1 ? " is" : "s are"} outside the recorded merge.`,
      subjectId,
      target: null,
      resolution: "Confirm the mentions refer to one subject, then merge; or record why they differ.",
    });
  }

  const heldUrls = new Set(artifacts.flatMap((artifact) => (artifact.sourceUrl ? [canonicalUrl(artifact.sourceUrl)] : [])));
  const seenUrls = new Set<string>();
  for (const artifact of artifacts) {
    const body = artifact.text ?? "";
    const own = artifact.sourceUrl ? canonicalUrl(artifact.sourceUrl) : null;
    for (const raw of body.match(/https?:\/\/[^\s<>"')\]]+/g) ?? []) {
      const url = canonicalUrl(raw);
      if (own === url) continue;
      if (heldUrls.has(url) || seenUrls.has(url)) continue;
      seenUrls.add(url);
      found.push({
        id: `missing-${url}`,
        kind: "missing_source",
        text: `${artifact.title} cites ${url}, which is not held.`,
        subjectId: artifact.id,
        target: url,
        resolution: "Fetch and preserve the cited page so the reference can be checked rather than trusted.",
      });
      if (seenUrls.size >= 20) break;
    }
  }
  return found;
}

/** Artifact id -> source group for one investigation: citations, supersessions and a shared source URL join artifacts. */
function lineageOf(artifacts: Artifact[], relationships: Relationship[]): Map<string, string> {
  return sourceGroups(
    artifacts.map((artifact) => ({ id: artifact.id, sourceKey: artifact.sourceUrl ? canonicalUrl(artifact.sourceUrl) : null })),
    relationships.filter((rel) => rel.kind === "cites" || rel.kind === "supersedes").map((rel) => ({ fromId: rel.fromId, toId: rel.toId })),
  );
}

/** Scheme and host are case-insensitive; the path is not, so it is kept as written. */
function canonicalUrl(raw: string): string {
  return raw
    .replace(/[.,;:!?)\]]+$/, "")
    .replace(/\/+$/, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, (origin) => origin.toLowerCase());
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

export function searchAllFold(
  events: StoredEvent[],
  query: string,
  asOf?: AsOf,
  filter?: SearchFilter,
): GlobalSearchHit[] {
  const fold = project(events, asOf);
  const hits: GlobalSearchHit[] = [];
  for (const investigation of fold.investigations.values()) {
    for (const hit of searchFold(events, investigation.id, query, asOf, filter)) {
      hits.push({ ...hit, investigationId: investigation.id, investigationTitle: investigation.title });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, 80);
}

function branchShape(value: unknown): value is AgentCampaign["branches"][number] {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record["objective"] === "string" && typeof record["status"] === "string" && typeof record["criterion"] === "string";
}

function traceShape(value: unknown): value is AgentCampaign["traces"][number] {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return typeof record["taskId"] === "string" && typeof record["role"] === "string";
}

function stringField(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return typeof value === "string" ? value : "";
}

function numberField(payload: Record<string, unknown>, key: string): number {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
