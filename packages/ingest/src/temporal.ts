/**
 * Temporal analysis over dated events: lanes per source so independent timelines can
 * be compared, gaps where the record is silent, and date disagreements on one subject.
 */

export type Dated = {
  id: string;
  /** ISO day, YYYY-MM-DD. */
  sortKey: string;
  precision: "day" | "month" | "year" | "instant";
  sourceId: string;
  sourceLabel: string;
};

export type TemporalGap = {
  from: string;
  to: string;
  days: number;
  beforeId: string;
  afterId: string;
};

export type TemporalLane<T extends Dated> = {
  sourceId: string;
  sourceLabel: string;
  events: T[];
  first: string;
  last: string;
};

export type LaneDivergence<T extends Dated> = {
  /** Lanes whose spans do not overlap at all. */
  a: TemporalLane<T>;
  b: TemporalLane<T>;
  separationDays: number;
};

const DAY_MS = 86_400_000;

export function daysBetween(a: string, b: string): number {
  const start = Date.parse(`${a.slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${b.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return 0;
  return Math.round((end - start) / DAY_MS);
}

/** Silent intervals of at least minDays between consecutive distinct dates. */
export function findGaps(events: Dated[], minDays: number): TemporalGap[] {
  const sorted = [...events].sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  const gaps: TemporalGap[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1]!;
    const next = sorted[i]!;
    const days = daysBetween(prev.sortKey, next.sortKey);
    if (days >= minDays) gaps.push({ from: prev.sortKey, to: next.sortKey, days, beforeId: prev.id, afterId: next.id });
  }
  return gaps;
}

export function laneBySource<T extends Dated>(events: T[]): TemporalLane<T>[] {
  const lanes = new Map<string, TemporalLane<T>>();
  for (const event of events) {
    const lane = lanes.get(event.sourceId) ?? {
      sourceId: event.sourceId,
      sourceLabel: event.sourceLabel,
      events: [],
      first: event.sortKey,
      last: event.sortKey,
    };
    lane.events.push(event);
    if (event.sortKey < lane.first) lane.first = event.sortKey;
    if (event.sortKey > lane.last) lane.last = event.sortKey;
    lanes.set(event.sourceId, lane);
  }
  for (const lane of lanes.values()) lane.events.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  return [...lanes.values()].sort((a, b) => a.first.localeCompare(b.first));
}

/** Pairs of lanes that never overlap in time: two sources describing different eras. */
export function laneDivergences<T extends Dated>(lanes: TemporalLane<T>[]): LaneDivergence<T>[] {
  const out: LaneDivergence<T>[] = [];
  for (let i = 0; i < lanes.length; i += 1) {
    for (let j = i + 1; j < lanes.length; j += 1) {
      const a = lanes[i]!;
      const b = lanes[j]!;
      if (a.last < b.first) out.push({ a, b, separationDays: daysBetween(a.last, b.first) });
      else if (b.last < a.first) out.push({ a, b, separationDays: daysBetween(b.last, a.first) });
    }
  }
  return out.sort((x, y) => y.separationDays - x.separationDays);
}

export type DateDisagreement = {
  subject: string;
  dates: { sortKey: string; sourceId: string; sourceLabel: string; id: string }[];
};

/**
 * One subject, several dates: when the same normalised statement carries different
 * dates across sources, that is an investigative lead, not a resolved fact.
 */
export function dateDisagreements(events: (Dated & { subject: string })[]): DateDisagreement[] {
  const bySubject = new Map<string, (Dated & { subject: string })[]>();
  for (const event of events) {
    if (!event.subject) continue;
    const list = bySubject.get(event.subject) ?? [];
    list.push(event);
    bySubject.set(event.subject, list);
  }
  const out: DateDisagreement[] = [];
  for (const [subject, list] of bySubject) {
    const distinct = new Map<string, (typeof list)[number]>();
    for (const item of list) if (!distinct.has(item.sortKey)) distinct.set(item.sortKey, item);
    if (distinct.size < 2) continue;
    out.push({
      subject,
      dates: [...distinct.values()]
        .map((item) => ({ sortKey: item.sortKey, sourceId: item.sourceId, sourceLabel: item.sourceLabel, id: item.id }))
        .sort((a, b) => a.sortKey.localeCompare(b.sortKey)),
    });
  }
  return out;
}
