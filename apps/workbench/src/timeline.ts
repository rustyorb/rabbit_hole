import { extractDateMentions } from "@rabbit-hole/ingest";
import type { Dossier, Selection } from "./types";

export type TimelineEvent = {
  id: string;
  sortKey: string;
  label: string;
  precision: "day" | "month" | "year" | "instant";
  sourceKind: "investigation" | "artifact" | "claim";
  sourceId: string;
  excerpt: string;
  uncertain: boolean;
};

export function buildTimeline(dossier: Dossier): TimelineEvent[] {
  const events: TimelineEvent[] = [
    {
      id: `inv-${dossier.investigation.id}`,
      sortKey: dossier.investigation.openedAt.slice(0, 10),
      label: "Investigation opened",
      precision: "instant",
      sourceKind: "investigation",
      sourceId: dossier.investigation.id,
      excerpt: dossier.investigation.title,
      uncertain: false,
    },
  ];
  for (const artifact of dossier.artifacts) {
    if (artifact.validFrom) {
      events.push({
        id: `af-${artifact.id}`,
        sortKey: artifact.validFrom.slice(0, 10),
        label: "Artifact valid time",
        precision: "day",
        sourceKind: "artifact",
        sourceId: artifact.id,
        excerpt: artifact.title,
        uncertain: false,
      });
    }
    if (artifact.text) {
      for (const mention of extractDateMentions(artifact.text)) {
        events.push({
          id: `am-${artifact.id}-${mention.start}`,
          sortKey: mention.sortKey,
          label: mention.raw,
          precision: mention.precision,
          sourceKind: "artifact",
          sourceId: artifact.id,
          excerpt: clipAround(artifact.text, mention.start, 80),
          uncertain: mention.precision === "year",
        });
      }
    }
  }
  for (const claim of dossier.claims) {
    if (claim.validFrom) {
      events.push({
        id: `cf-${claim.id}`,
        sortKey: claim.validFrom.slice(0, 10),
        label: "Claim valid time",
        precision: "day",
        sourceKind: "claim",
        sourceId: claim.id,
        excerpt: claim.text,
        uncertain: false,
      });
    }
    for (const mention of extractDateMentions(claim.text)) {
      events.push({
        id: `cm-${claim.id}-${mention.start}`,
        sortKey: mention.sortKey,
        label: mention.raw,
        precision: mention.precision,
        sourceKind: "claim",
        sourceId: claim.id,
        excerpt: clipAround(claim.text, mention.start, 80),
        uncertain: mention.precision === "year",
      });
    }
  }
  events.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  return events;
}

export function selectionFromTimeline(event: TimelineEvent): Selection | null {
  if (event.sourceKind === "artifact") return { kind: "artifact", id: event.sourceId };
  if (event.sourceKind === "claim") return { kind: "claim", id: event.sourceId };
  return null;
}

function clipAround(text: string, index: number, radius: number): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}
