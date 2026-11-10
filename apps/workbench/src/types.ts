export type EpistemicStatus =
  | "hypothetical"
  | "source_documented"
  | "independently_corroborated"
  | "contested"
  | "contradicted";

export type Epistemic = {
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
  title: string;
  mediaType: string;
  sha256: string;
  byteLength: number;
  text: string | null;
  filename: string | null;
  sourceUrl: string | null;
  acquiredBy: string | null;
  validFrom: string | null;
  recordedAt: string;
};

export type Entity = {
  id: string;
  name: string;
  kind: string;
  artifactId: string;
  start: number;
  end: number;
};

export type Claim = {
  id: string;
  text: string;
  artifactId: string;
  start: number;
  end: number;
  entityIds: string[];
  validFrom: string | null;
  locator: string | null;
  epistemic: Epistemic;
};

export type Operation = {
  id: string;
  kind: string;
  status: string;
  summary: string;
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

export type Briefing = {
  id: string;
  title: string;
  lines: { text: string; subjectId: string | null }[];
  actions: string[];
  recordedAt: string;
};

export type OpenQuestion = {
  id: string;
  kind: string;
  text: string;
  subjectId: string;
  target: string | null;
  resolution: string;
};

export type FrontierPolicy = {
  investigationId: string;
  autoFetch: boolean;
  autoBurrow: boolean;
  allowedHosts: string[];
  maxTurnsPerPass: number;
  recordedAt: string;
};

export type Opportunity = {
  kind: "change_check" | "missing_source" | "conflict" | "echo_disagreement" | "watch" | "question";
  subjectId: string;
  target: string | null;
  label: string;
  objective: string;
  score: number;
  reasons: string[];
  automatic: boolean;
};

export type Echo = {
  kind: "entity" | "artifact" | "claim";
  label: string;
  subjectId: string;
  otherInvestigationId: string;
  otherInvestigationTitle: string;
  otherId: string;
  disagreement: { here: string; there: string } | null;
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

/** A record taken out of view by a tombstone that has not been restored. */
export type Tombstone = {
  targetId: string;
  targetKind: "artifact" | "claim" | "entity";
  label: string;
  recordedAt: string;
  /** For an artifact: what was read from it and left the view with it. */
  hides: { claims: number; entities: number };
};

export type Dossier = {
  investigation: Investigation;
  artifacts: Artifact[];
  entities: Entity[];
  claims: Claim[];
  tombstones: Tombstone[];
  operations: Operation[];
  hypotheses: Hypothesis[];
  watches: WatchTarget[];
  frontierSchedule: { intervalHours: number; nextDueAt: string; recordedAt: string } | null;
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

export type GraphDiff = {
  from: string;
  to: string | null;
  addedNodes: GraphNode[];
  removedNodes: GraphNode[];
  addedEdges: GraphEdge[];
  removedEdges: GraphEdge[];
  relabeled: { claimId: string; text: string; before: string; after: string }[];
};

export type SearchHit = {
  kind: "claim" | "entity" | "artifact";
  id: string;
  label: string;
  snippet: string;
  artifactId: string | null;
  status: string | null;
  score: number;
  match: "exact" | "lexical" | "semantic";
  matched: string[];
};

export type AsOf = {
  recordedAt: string;
  validTime: string;
};

export type Selection = {
  kind: "artifact" | "claim" | "entity";
  id: string;
};

export type AgentTraceRecord = {
  taskId: string;
  role: string;
  model: string;
  status: string;
  toolCalls: number;
  findings: { text: string; kind: string }[];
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
  kind: string;
  subjectId: string;
  objective: string | null;
  traces: AgentTraceRecord[];
  branches: CampaignBranch[];
  outcome: { claims: number; hypotheses: number; artifacts: number; openQuestions: number; contradictions: number } | null;
  recordedAt: string;
};

export type Hypothesis = {
  id: string;
  text: string;
  subjectId: string | null;
  author: string;
  kind: string;
  falsificationCriteria: string;
  supportClaimIds: string[];
  recordedAt: string;
};

export type WatchTarget = {
  id: string;
  subjectId: string;
  label: string;
  recordedAt: string;
};

export type IntakeReport = {
  artifactId: string;
  submitted: {
    title: string;
    mediaType: string;
    byteLength: number;
    claims: number;
    entities: number;
    anchored: number;
    anchoring: "line" | "row" | "path" | "none";
    duplicate: boolean;
  };
  known: {
    repeatedEntities: { name: string; artifactIds: string[] }[];
    echoes: Echo[];
    cites: { artifactId: string; title: string }[];
  };
  unfamiliar: {
    newEntities: { id: string; name: string; kind: string }[];
    unsupportedClaims: number;
  };
  opportunities: OpenQuestion[];
  quality: string[];
};

export type GlobalSearchHit = SearchHit & {
  investigationId: string;
  investigationTitle: string;
};

export type ViewId = "graph" | "inspector" | "dossier" | "search" | "agents" | "timeline" | "map" | "lab";
