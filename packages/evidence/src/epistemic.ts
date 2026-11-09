import type { EpistemicAssessment } from "./types.js";

export type ClaimRef = {
  id: string;
  text: string;
  artifactId: string | null;
};

export type ContradictionRef = {
  claimId: string;
  otherClaimId: string;
};

/** Lowercase, strip punctuation, collapse whitespace. Same proposition, different casing, still matches. */
export function normalizeProposition(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Epistemic status is derived from provenance. Callers cannot pass a label in.
 * Contradiction outranks corroboration. Repetition inside one artifact is not corroboration.
 */
export function classifyClaim(
  claim: ClaimRef,
  corpus: { claims: ClaimRef[]; contradictions: ContradictionRef[] },
): EpistemicAssessment {
  const contradictingClaimIds = contradictionsOf(claim.id, corpus.contradictions);
  const supportArtifactIds = supportOf(claim, corpus.claims);

  if (contradictingClaimIds.length > 0) {
    const beaten = contradictingClaimIds.some((id) => {
      const other = corpus.claims.find((item) => item.id === id);
      if (!other) return false;
      return supportOf(other, corpus.claims).length > supportArtifactIds.length;
    });
    if (beaten) {
      return {
        status: "contradicted",
        rule: "contradiction.contradicted",
        basis: "A contradicting claim is anchored to more independent artifacts.",
        supportArtifactIds,
        contradictingClaimIds,
      };
    }
    return {
      status: "contested",
      rule: "contradiction.contested",
      basis: `A recorded contradiction cites ${contradictingClaimIds.length} other claim${contradictingClaimIds.length === 1 ? "" : "s"}.`,
      supportArtifactIds,
      contradictingClaimIds,
    };
  }

  if (!claim.artifactId) {
    return {
      status: "hypothetical",
      rule: "unanchored.hypothetical",
      basis: "No source anchor.",
      supportArtifactIds,
      contradictingClaimIds,
    };
  }

  if (supportArtifactIds.length >= 2) {
    return {
      status: "independently_corroborated",
      rule: "lineage.independently_corroborated",
      basis: `The same proposition is anchored to ${supportArtifactIds.length} artifacts with no shared source.`,
      supportArtifactIds,
      contradictingClaimIds,
    };
  }

  return {
    status: "source_documented",
    rule: "anchor.source_documented",
    basis: "Anchored to one preserved artifact.",
    supportArtifactIds,
    contradictingClaimIds,
  };
}

function contradictionsOf(claimId: string, contradictions: ContradictionRef[]): string[] {
  const ids = new Set<string>();
  for (const link of contradictions) {
    if (link.claimId === claimId) ids.add(link.otherClaimId);
    if (link.otherClaimId === claimId) ids.add(link.claimId);
  }
  return [...ids];
}

function supportOf(claim: ClaimRef, claims: ClaimRef[]): string[] {
  const norm = normalizeProposition(claim.text);
  const artifacts = new Set<string>();
  if (claim.artifactId) artifacts.add(claim.artifactId);
  for (const other of claims) {
    if (!other.artifactId) continue;
    if (normalizeProposition(other.text) !== norm) continue;
    artifacts.add(other.artifactId);
  }
  return [...artifacts];
}
