import type { Dossier, OpenQuestion } from "./types.js";

/**
 * What a DROP produced, read against the ledger: what was submitted, what the
 * investigation (and the others) already knew, what is new, and where to go next.
 * Derived from the dossier only; nothing here is written back.
 */
export type IntakeReport = {
  artifactId: string;
  submitted: {
    title: string;
    mediaType: string;
    byteLength: number;
    claims: number;
    entities: number;
    anchored: number;
    /** Highest-quality anchor the extractor managed: line/row locators, or none. */
    anchoring: "line" | "row" | "path" | "none";
    duplicate: boolean;
  };
  known: {
    /** Names in this artifact already carried by other artifacts in this investigation. */
    repeatedEntities: { name: string; artifactIds: string[] }[];
    /** Records that resonate with other investigations. */
    echoes: Dossier["echoes"];
    /** Held artifacts this one cites by title. */
    cites: { artifactId: string; title: string }[];
  };
  unfamiliar: {
    /** Names first seen in this artifact, anywhere in memory. */
    newEntities: { id: string; name: string; kind: string }[];
    /** Claims that no other artifact corroborates or contests yet. */
    unsupportedClaims: number;
  };
  opportunities: OpenQuestion[];
  /** Plain statement of what intake could and could not do with this material. */
  quality: string[];
};

export function intakeReport(dossier: Dossier, artifactId: string, duplicate = false): IntakeReport | null {
  const artifact = dossier.artifacts.find((item) => item.id === artifactId);
  if (!artifact) return null;
  const claims = dossier.claims.filter((claim) => claim.artifactId === artifactId);
  const entities = dossier.entities.filter((entity) => entity.artifactId === artifactId);
  const claimIds = new Set(claims.map((claim) => claim.id));
  const entityIds = new Set(entities.map((entity) => entity.id));
  const norm = (name: string) => name.trim().toLowerCase();

  const elsewhere = new Map<string, Set<string>>();
  for (const entity of dossier.entities) {
    if (entity.artifactId === artifactId) continue;
    const set = elsewhere.get(norm(entity.name)) ?? new Set<string>();
    set.add(entity.artifactId);
    elsewhere.set(norm(entity.name), set);
  }
  const echoNames = new Set(dossier.echoes.filter((echo) => echo.kind === "entity").map((echo) => norm(echo.label)));

  const repeatedEntities = entities
    .filter((entity) => elsewhere.has(norm(entity.name)))
    .map((entity) => ({ name: entity.name, artifactIds: [...(elsewhere.get(norm(entity.name)) ?? [])] }));
  const newEntities = entities
    .filter((entity) => !elsewhere.has(norm(entity.name)) && !echoNames.has(norm(entity.name)))
    .map((entity) => ({ id: entity.id, name: entity.name, kind: entity.kind }));

  const names = new Set(entities.map((entity) => norm(entity.name)));
  const propositions = new Set(claims.map((claim) => norm(claim.text)));
  const echoes = dossier.echoes.filter(
    (echo) =>
      (echo.kind === "artifact" && echo.subjectId === artifactId) ||
      (echo.kind === "claim" && (claimIds.has(echo.subjectId) || propositions.has(norm(echo.label)))) ||
      (echo.kind === "entity" && (entityIds.has(echo.subjectId) || names.has(norm(echo.label)))),
  );

  const cites = dossier.artifacts
    .filter((other) => other.id !== artifactId && other.title.trim().length >= 8 && (artifact.text ?? "").toLowerCase().includes(other.title.trim().toLowerCase()))
    .map((other) => ({ artifactId: other.id, title: other.title }));

  const unsupportedClaims = claims.filter(
    (claim) => claim.epistemic.status === "source_documented" && claim.epistemic.contradictingClaimIds.length === 0,
  ).length;

  const opportunities = dossier.openQuestions.filter(
    (question) =>
      claimIds.has(question.subjectId) ||
      entityIds.has(question.subjectId) ||
      question.subjectId === artifactId ||
      (question.target !== null && claimIds.has(question.target)) ||
      [...names].some((name) => name.length >= 4 && question.text.toLowerCase().includes(name)),
  );

  const anchored = claims.filter((claim) => claim.locator !== null).length;
  const anchoring: IntakeReport["submitted"]["anchoring"] =
    claims.some((claim) => claim.locator?.startsWith("row ")) ? "row"
    : claims.some((claim) => claim.locator?.startsWith("path ")) ? "path"
    : anchored > 0 ? "line"
    : "none";

  const quality: string[] = [];
  if (duplicate) quality.push("Byte-identical to an artifact already held; nothing new was recorded.");
  if (!artifact.text) quality.push("No text could be extracted; the bytes are preserved and hashed but no claims were derived.");
  else if (claims.length === 0) quality.push("Text was read but no sentence-sized assertions were found.");
  if (artifact.text && anchored < claims.length) quality.push(`${claims.length - anchored} of ${claims.length} claims lack a source locator.`);
  if (artifact.mediaType.startsWith("image/")) quality.push("Image intake records format and dimensions only; OCR and visual analysis are not available in this build.");
  if (artifact.sourceUrl) quality.push(`Acquired from ${artifact.sourceUrl}; the snapshot is what the ledger holds, not the live page.`);
  if (quality.length === 0) quality.push(`${claims.length} claims anchored to ${anchoring === "row" ? "rows" : anchoring === "path" ? "paths" : "lines"}; every one traces to this artifact.`);

  return {
    artifactId,
    submitted: {
      title: artifact.title,
      mediaType: artifact.mediaType,
      byteLength: artifact.byteLength,
      claims: claims.length,
      entities: entities.length,
      anchored,
      anchoring,
      duplicate,
    },
    known: { repeatedEntities, echoes, cites },
    unfamiliar: { newEntities, unsupportedClaims },
    opportunities,
    quality,
  };
}
