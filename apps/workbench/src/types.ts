export type EpistemicStatus =
  | "hypothetical"
  | "source_documented"
  | "independently_corroborated"
  | "contested";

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

export type OpenQuestion = {
  id: string;
  kind: string;
  text: string;
  subjectId: string;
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

export type Dossier = {
  investigation: Investigation;
  artifacts: Artifact[];
  entities: Entity[];
  claims: Claim[];
  operations: Operation[];
  identityCandidates: IdentityCandidate[];
  identityMerges: IdentityMerge[];
  openQuestions: OpenQuestion[];
  citation: CitationReport;
  graph: { nodes: GraphNode[]; edges: GraphEdge[] };
  eventCount: number;
};

export type SearchHit = {
  kind: "claim" | "entity" | "artifact";
  id: string;
  label: string;
  snippet: string;
  artifactId: string | null;
  status: string | null;
};

export type AsOf = {
  recordedAt: string;
  validTime: string;
};

export type Selection = {
  kind: "artifact" | "claim" | "entity";
  id: string;
};

export type ViewId = "graph" | "inspector" | "dossier" | "search";
