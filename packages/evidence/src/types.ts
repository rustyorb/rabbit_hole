export type EventType =
  | "investigation.opened"
  | "investigation.retitled"
  | "investigation.budget_raised"
  | "frontier.briefing"
  | "artifact.preserved"
  | "entity.noted"
  | "claim.asserted"
  | "relationship.linked"
  | "contradiction.recorded"
  | "operation.recorded"
  | "record.tombstoned"
  | "record.restored"
  | "identity.merged"
  | "identity.split"
  | "hypothesis.proposed"
  | "hypothesis.refined"
  | "investigation.watch_added"
  | "investigation.frontier_scheduled"
  | "investigation.policy_set"
  | "agent.campaign.recorded";

export type StoredEvent = {
  id: string;
  seq: number;
  streamId: string;
  type: EventType;
  payload: Record<string, unknown>;
  validFrom: string | null;
  validTo: string | null;
  recordedAt: string;
  causedBy: string | null;
  supersedes: string | null;
};

export type AsOf = {
  recordedAt?: string;
  validTime?: string;
};

export type EpistemicStatus =
  | "hypothetical"
  | "source_documented"
  | "independently_corroborated"
  | "contested"
  | "contradicted";

export type EpistemicAssessment = {
  status: EpistemicStatus;
  rule: string;
  basis: string;
  supportArtifactIds: string[];
  contradictingClaimIds: string[];
};

export type Investigation = {
  id: string;
  title: string;
  openedAt: string;
  toolCallLimit: number;
};

export type Artifact = {
  id: string;
  investigationId: string;
  title: string;
  mediaType: string;
  sha256: string;
  byteLength: number;
  text: string | null;
  filename: string | null;
  /** Where the bytes were acquired from, when they came over the network. */
  sourceUrl: string | null;
  /** Who or what acquired it: "analyst", an agent role, or "frontier". */
  acquiredBy: string | null;
  validFrom: string | null;
  recordedAt: string;
};

export type Entity = {
  id: string;
  investigationId: string;
  name: string;
  kind: string;
  artifactId: string;
  start: number;
  end: number;
};

export type Claim = {
  id: string;
  investigationId: string;
  text: string;
  artifactId: string;
  start: number;
  end: number;
  entityIds: string[];
  validFrom: string | null;
  /** Derived source location inside the artifact text: `line N` or `row N`. */
  locator: string | null;
  epistemic: EpistemicAssessment;
};

export type Relationship = {
  id: string;
  investigationId: string;
  fromId: string;
  toId: string;
  kind: string;
};

export type Operation = {
  id: string;
  investigationId: string;
  kind: string;
  status: string;
  summary: string;
  artifactId: string | null;
  recordedAt: string;
};

export type IdentityCandidate = {
  label: string;
  entityIds: string[];
  artifactIds: string[];
};

export type IdentityMerge = {
  id: string;
  label: string;
  entityIds: string[];
};

export type AgentTraceRecord = {
  taskId: string;
  role: string;
  model: string;
  status: string;
  toolCalls: number;
  turns: number;
  findings: { text: string; kind: string; subjectId: string | null }[];
  uncertainty: string;
  nextActions: string[];
  error: string | null;
};

export type CampaignBranch = {
  objective: string;
  role: string;
  done: string | null;
  status: string;
  depth: number;
  turns: number;
  toolCalls: number;
  retrieved: number;
  inferred: number;
  unverified: number;
  criterion: "met" | "unmet" | "unknown";
  nextActions: string[];
  taskIds: string[];
  /** Expected information gain the branch was ranked by (relevance, novelty, gain); absent on older records. */
  gain?: { relevance: number; novelty: number; gain: number } | null;
  /** Why the branch was not run, when it was not. */
  skipReason?: string | null;
};

export type AgentCampaign = {
  id: string;
  investigationId: string;
  kind: "burrow" | "tribunal" | "frontier";
  subjectId: string;
  /** The objective the campaign was launched with, when it was a fork or resume rather than a plain subject. */
  objective: string | null;
  traces: AgentTraceRecord[];
  /** Per-branch purpose, status, trail, and criterion (burrow campaigns). */
  branches: CampaignBranch[];
  /** Ledger delta measured at the end of the campaign. */
  outcome: { claims: number; hypotheses: number; artifacts: number; openQuestions: number; contradictions: number } | null;
  recordedAt: string;
};

export type Hypothesis = {
  id: string;
  investigationId: string;
  text: string;
  subjectId: string | null;
  author: string;
  kind: "inference" | "gap" | "finding";
  falsificationCriteria: string;
  supportClaimIds: string[];
  recordedAt: string;
};

export type WatchTarget = {
  id: string;
  investigationId: string;
  subjectId: string;
  label: string;
  recordedAt: string;
};

export type FrontierSchedule = {
  investigationId: string;
  intervalHours: number;
  nextDueAt: string;
  recordedAt: string;
};

/**
 * The execution contract for autonomous work on one investigation. What is not
 * authorized here is reported as a pending decision instead of being done.
 */
export type FrontierPolicy = {
  investigationId: string;
  /** Re-fetch watched sources and fetch cited sources without asking. */
  autoFetch: boolean;
  /** Launch burrows on conflicts, watches, and open questions without asking. */
  autoBurrow: boolean;
  /** Hostnames the Frontier may fetch from; empty means any host the tools allow. */
  allowedHosts: string[];
  /** Model turns one pass may spend across all burrows. */
  maxTurnsPerPass: number;
  recordedAt: string;
};

export const DEFAULT_FRONTIER_POLICY: Omit<FrontierPolicy, "investigationId" | "recordedAt"> = {
  autoFetch: true,
  autoBurrow: true,
  allowedHosts: [],
  maxTurnsPerPass: 12,
};

/** A ranked piece of autonomous work, scored by expected information gain and novelty. */
export type Opportunity = {
  kind: "change_check" | "missing_source" | "conflict" | "echo_disagreement" | "watch" | "question";
  subjectId: string;
  /** URL for fetch work, else null. */
  target: string | null;
  label: string;
  objective: string;
  score: number;
  reasons: string[];
  /** Under the current policy, would a Frontier pass do this unasked? */
  automatic: boolean;
};

/** A source-linked record of what an autonomous run changed and what it recommends. */
export type Briefing = {
  id: string;
  investigationId: string;
  title: string;
  /** Each line names what changed; ids reference artifacts, claims, or questions. */
  lines: { text: string; subjectId: string | null }[];
  actions: string[];
  recordedAt: string;
};

export type GlobalSearchHit = SearchHit & {
  investigationId: string;
  investigationTitle: string;
};

export type OpenQuestion = {
  id: string;
  /**
   * conflict: two anchored claims disagree; a third independent source would settle it.
   * missing_source: an artifact cites a URL that is not held; fetching it closes the gap.
   */
  kind: "contested" | "contradicted" | "hypothetical" | "identity" | "conflict" | "missing_source";
  text: string;
  subjectId: string;
  /** For conflict: the other claim. For missing_source: the URL to fetch. */
  target: string | null;
  /** What evidence would close this question; the Frontier uses it to pick work. */
  resolution: string;
};

export type CitationReport = {
  cycles: string[][];
  statement: string;
};

export type GraphNode = {
  id: string;
  kind: "artifact" | "claim" | "entity";
  label: string;
};

export type GraphEdge = {
  id: string;
  from: string;
  to: string;
  kind: string;
};

/**
 * Something this investigation shares with another one. Echoes are derived from the
 * same ledger the dossiers are built from; they are leads, never merged findings.
 */
export type Echo = {
  kind: "entity" | "artifact" | "claim";
  /** Normalized name, sha256 prefix, or proposition. */
  label: string;
  /** Record in this investigation. */
  subjectId: string;
  otherInvestigationId: string;
  otherInvestigationTitle: string;
  /** Record in the other investigation. */
  otherId: string;
  /** For claims: the two epistemic statuses when they differ, else null. */
  disagreement: { here: string; there: string } | null;
};

/**
 * A record that a tombstone took out of view and no restore has brought back. The dossier lists
 * them so that what was hidden can be seen, and undone, without reading the event log.
 */
export type Tombstone = {
  targetId: string;
  targetKind: "artifact" | "claim" | "entity";
  /** The artifact title, claim text or entity name, as it stood when it left the view. */
  label: string;
  recordedAt: string;
  /** For an artifact: the claims and entities read from it, which are out of view with it. */
  hides: { claims: number; entities: number };
};

export type Dossier = {
  investigation: Investigation;
  artifacts: Artifact[];
  entities: Entity[];
  claims: Claim[];
  tombstones: Tombstone[];
  relationships: Relationship[];
  operations: Operation[];
  hypotheses: Hypothesis[];
  watches: WatchTarget[];
  frontierSchedule: FrontierSchedule | null;
  frontierPolicy: FrontierPolicy;
  opportunities: Opportunity[];
  briefings: Briefing[];
  agentCampaigns: AgentCampaign[];
  identityCandidates: IdentityCandidate[];
  identityMerges: IdentityMerge[];
  openQuestions: OpenQuestion[];
  citation: CitationReport;
  echoes: Echo[];
  graph: { nodes: GraphNode[]; edges: GraphEdge[]; analytics: GraphAnalytics };
  eventCount: number;
};

export type GraphAnalytics = {
  components: { id: string; nodeIds: string[] }[];
  degree: Record<string, number>;
  isolated: string[];
  hubs: { id: string; degree: number }[];
  bridges: string[];
};

export type SearchHit = {
  kind: "claim" | "entity" | "artifact";
  id: string;
  label: string;
  snippet: string;
  artifactId: string | null;
  status: string | null;
  /** Hybrid rank: BM25 over stemmed tokens + trigram resemblance. Higher first. */
  score: number;
  /** exact: phrase present; lexical: every query term present; semantic: resemblance only, never proof. */
  match: "exact" | "lexical" | "semantic";
  matched: string[];
};

export type SearchFilter = {
  kind?: string;
  status?: string;
  semantic?: boolean;
};

export type Extraction = {
  claims: { text: string; start: number; end: number }[];
  entities: { text: string; start: number; end: number; kind: string }[];
  mentions: { claimIndex: number; entityIndex: number }[];
};

export type IngestInput = {
  investigationId: string;
  title: string;
  mediaType: string;
  filename: string | null;
  bytes: Buffer;
  text: string | null;
  validFrom: string | null;
  extraction: Extraction;
  sourceUrl?: string | null | undefined;
  acquiredBy?: string | null | undefined;
};

export type IngestResult = {
  artifactId: string;
  duplicate: boolean;
  /** True when the duplicate is a tombstoned artifact: nothing was added and it is still out of view. */
  tombstoned: boolean;
  claimIds: string[];
  entityIds: string[];
  operationId: string;
};
