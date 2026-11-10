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
/**
 * Two propositions that are word-for-word identical except at positions where both hold a
 * different number (a year, a count, a frequency) are in numeric conflict. This is derived
 * from the text itself, not asserted by anyone, so it is reported under its own rule.
 */
export function numericConflict(a: string, b: string): boolean {
  const left = normalizeProposition(a).split(" ");
  const right = normalizeProposition(b).split(" ");
  if (left.length !== right.length || left.length < 3) return false;
  let conflicts = 0;
  for (let index = 0; index < left.length; index += 1) {
    const x = left[index] ?? "";
    const y = right[index] ?? "";
    if (x === y) continue;
    if (/^\d+([.,]\d+)?$/.test(x) && /^\d+([.,]\d+)?$/.test(y)) {
      conflicts += 1;
      continue;
    }
    return false;
  }
  return conflicts > 0;
}

export function classifyClaim(
  claim: ClaimRef,
  corpus: {
    claims: ClaimRef[];
    contradictions: ContradictionRef[];
    /** Artifact id -> source group (see `sourceGroups`). Artifacts in one group are one source; absent, every artifact stands alone. */
    sourceOf?: ReadonlyMap<string, string> | undefined;
  },
): EpistemicAssessment {
  const recorded = contradictionsOf(claim.id, corpus.contradictions);
  const derived = corpus.claims
    .filter((other) => other.id !== claim.id && other.artifactId && !recorded.includes(other.id) && numericConflict(claim.text, other.text))
    .map((other) => other.id);
  const contradictingClaimIds = [...recorded, ...derived];
  const supportArtifactIds = supportOf(claim, corpus.claims, corpus.sourceOf);

  if (contradictingClaimIds.length > 0) {
    const beaten = contradictingClaimIds.some((id) => {
      const other = corpus.claims.find((item) => item.id === id);
      if (!other) return false;
      return supportOf(other, corpus.claims, corpus.sourceOf).length > supportArtifactIds.length;
    });
    if (beaten) {
      return {
        status: "contradicted",
        rule: recorded.length > 0 ? "contradiction.contradicted" : "numeric_conflict.contradicted",
        basis: "A contradicting claim is anchored to more independent artifacts.",
        supportArtifactIds,
        contradictingClaimIds,
      };
    }
    if (recorded.length > 0) {
      return {
        status: "contested",
        rule: "contradiction.contested",
        basis: `A recorded contradiction cites ${recorded.length} other claim${recorded.length === 1 ? "" : "s"}.`,
        supportArtifactIds,
        contradictingClaimIds,
      };
    }
    return {
      status: "contested",
      rule: "numeric_conflict.contested",
      basis: `${derived.length} other anchored claim${derived.length === 1 ? "" : "s"} state${derived.length === 1 ? "s" : ""} the same proposition with a different number or date.`,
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

/** One artifact per independent source that states the proposition; the claim's own artifact stands for its source. */
function supportOf(claim: ClaimRef, claims: ClaimRef[], sourceOf?: ReadonlyMap<string, string>): string[] {
  const norm = normalizeProposition(claim.text);
  const artifacts: string[] = [];
  const sources = new Set<string>();
  const add = (artifactId: string) => {
    const source = sourceOf?.get(artifactId) ?? artifactId;
    if (sources.has(source)) return;
    sources.add(source);
    artifacts.push(artifactId);
  };
  if (claim.artifactId) add(claim.artifactId);
  for (const other of claims) {
    if (!other.artifactId) continue;
    if (normalizeProposition(other.text) !== norm) continue;
    add(other.artifactId);
  }
  return artifacts;
}
