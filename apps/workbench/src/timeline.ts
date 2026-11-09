import { dateDisagreements, extractDateMentions, findGaps, laneBySource, laneDivergences } from "@rabbit-hole/ingest";
import type { DateDisagreement, LaneDivergence, TemporalGap, TemporalLane } from "@rabbit-hole/ingest";
import type { Dossier, Selection } from "./types";

export type TimelineEvent = {
  id: string;
  sortKey: string;
  label: string;
  precision: "day" | "month" | "year" | "instant";
  sourceKind: "investigation" | "artifact" | "claim";
  sourceId: string;
  /** Lane key: the artifact the event came from, so independent sources can be compared. */
  laneId: string;
  sourceLabel: string;
  excerpt: string;
  uncertain: boolean;
  /** Normalised statement with dates removed, for spotting one subject carrying several dates. */
  subject: string;
};

export function buildTimeline(dossier: Dossier): TimelineEvent[] {
  const artifactTitle = new Map(dossier.artifacts.map((artifact) => [artifact.id, artifact.title]));
  const events: TimelineEvent[] = [
    {
      id: `inv-${dossier.investigation.id}`,
      sortKey: dossier.investigation.openedAt.slice(0, 10),
      label: "Investigation opened",
      precision: "instant",
      sourceKind: "investigation",
      sourceId: dossier.investigation.id,
      laneId: "investigation",
      sourceLabel: "Investigation",
      excerpt: dossier.investigation.title,
      uncertain: false,
      subject: "",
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
        laneId: artifact.id,
        sourceLabel: artifact.title,
        excerpt: artifact.title,
        uncertain: false,
        subject: "",
      });
    }
    if (artifact.text) {
      for (const mention of extractDateMentions(artifact.text)) {
        const excerpt = clipAround(artifact.text, mention.start, 80);
        events.push({
          id: `am-${artifact.id}-${mention.start}`,
          sortKey: mention.sortKey,
          label: mention.raw,
          precision: mention.precision,
          sourceKind: "artifact",
          sourceId: artifact.id,
          laneId: artifact.id,
          sourceLabel: artifact.title,
          excerpt,
          uncertain: mention.precision === "year",
          subject: "",
        });
      }
    }
  }
  for (const claim of dossier.claims) {
    const sourceLabel = artifactTitle.get(claim.artifactId) ?? "Claim";
    const subject = subjectOf(claim.text);
    if (claim.validFrom) {
      events.push({
        id: `cf-${claim.id}`,
        sortKey: claim.validFrom.slice(0, 10),
        label: "Claim valid time",
        precision: "day",
        sourceKind: "claim",
        sourceId: claim.id,
        laneId: claim.artifactId,
        sourceLabel,
        excerpt: claim.text,
        uncertain: false,
        // Valid time is inherited from the artifact; only dates the statement itself names count as its subject date.
        subject: "",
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
        laneId: claim.artifactId,
        sourceLabel,
        excerpt: clipAround(claim.text, mention.start, 80),
        uncertain: mention.precision === "year",
        subject,
      });
    }
  }
  events.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  return events;
}

export type TimelineAnalysis = {
  lanes: TemporalLane<LaneEvent>[];
  gaps: TemporalGap[];
  divergences: LaneDivergence<LaneEvent>[];
  disagreements: DateDisagreement[];
  uncertain: TimelineEvent[];
};

type LaneEvent = TimelineEvent & { sourceId: string; sourceLabel: string };

export function analyzeTimeline(events: TimelineEvent[], gapDays: number): TimelineAnalysis {
  const dated = events
    .filter((event) => event.sourceKind !== "investigation")
    .map((event) => ({ ...event, sourceId: event.laneId }));
  const lanes = laneBySource(dated);
  return {
    lanes,
    gaps: findGaps(dated, gapDays),
    divergences: laneDivergences(lanes),
    disagreements: dateDisagreements(dated.filter((event) => event.sourceKind === "claim")),
    uncertain: events.filter((event) => event.uncertain),
  };
}

export function selectionFromTimeline(event: TimelineEvent): Selection | null {
  if (event.sourceKind === "artifact") return { kind: "artifact", id: event.sourceId };
  if (event.sourceKind === "claim") return { kind: "claim", id: event.sourceId };
  return null;
}

/** Strip dates and digits so "withdrawn in 1979" and "withdrawn in 1981" share a subject. */
function subjectOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/\b(19|20)\d{2}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b\d{1,2}\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(19|20)\d{2}\b/g, " ")
    .replace(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2},?\s+(19|20)\d{2}\b/g, " ")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function clipAround(text: string, index: number, radius: number): string {
  const start = Math.max(0, index - radius);
  const end = Math.min(text.length, index + radius);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}
