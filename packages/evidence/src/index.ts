export { classifyClaim, normalizeProposition } from "./epistemic.js";
export { assessCitations } from "./lineage.js";
export { analyzeGraph, diffDossiers } from "./graph.js";
export type { GraphDiff } from "./graph.js";
export { openStore, EvidenceStore, StoreError } from "./store.js";
export type {
  Artifact,
  AsOf,
  Claim,
  Dossier,
  Entity,
  EpistemicAssessment,
  EpistemicStatus,
  Extraction,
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
} from "./types.js";
