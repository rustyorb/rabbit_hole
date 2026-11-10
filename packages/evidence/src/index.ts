export { classifyClaim, normalizeProposition } from "./epistemic.js";
export { assessCitations } from "./lineage.js";
export { analyzeGraph, diffDossiers } from "./graph.js";
export type { GraphDiff } from "./graph.js";
export { openStore, EvidenceStore, StoreError, MIN_FRONTIER_INTERVAL_HOURS, MAX_FRONTIER_INTERVAL_HOURS } from "./store.js";
export { rankOpportunities, policyAllowsHost } from "./project.js";
export { buildRanker, tokenize, stem, trigrams } from "./rank.js";
export { intakeReport } from "./intake.js";
export type { IntakeReport } from "./intake.js";
export type { MatchGrade, RankedDocument, Ranker } from "./rank.js";
export { DEFAULT_FRONTIER_POLICY } from "./types.js";
export type {
  Artifact,
  AsOf,
  Claim,
  Dossier,
  Entity,
  EpistemicAssessment,
  EpistemicStatus,
  Extraction,
  FrontierPolicy,
  Opportunity,
  Hypothesis,
  Echo,
  GraphAnalytics,
  GraphEdge,
  GraphNode,
  GlobalSearchHit,
  WatchTarget,
  Briefing,
  AgentCampaign,
  AgentTraceRecord,
  CitationReport,
  IdentityCandidate,
  IdentityMerge,
  OpenQuestion,
  SearchFilter,
  IngestInput,
  IngestResult,
  Investigation,
  Operation,
  Relationship,
  SearchHit,
  StoredEvent,
  Tombstone,
} from "./types.js";
