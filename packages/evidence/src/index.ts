export { classifyClaim, normalizeProposition } from "./epistemic.js";
export { assessCitations } from "./lineage.js";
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
  GraphEdge,
  GraphNode,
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
