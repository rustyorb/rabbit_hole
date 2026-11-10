import type { PlannedTask } from "./contract.js";

/**
 * Information-gain prioritization. Candidate work is ranked by what it could add to the ledger
 * relative to its cost, not by how interesting it sounds. The score is a deterministic reading
 * of terms: relevance (does the task stay on the subject and its open questions?) and novelty
 * (how much of what it asks for is not already held?). Every skipped task carries the reason.
 */
export type GainScore = {
  /** Share of task terms that touch the subject or an open question (0–1). */
  relevance: number;
  /** Share of task terms the held claims do not already contain (0–1). */
  novelty: number;
  /** Expected yield per unit of budget (0–1). */
  gain: number;
  /** Content terms in objective + criterion. */
  terms: number;
  /** Content terms in the objective alone; drift is judged on these. */
  focus: number;
};

export type RankedTask<T> = { task: T; score: GainScore; rank: number };
export type SkippedTask<T> = { task: T; score: GainScore; reason: string };

export type GainContext = {
  /** The subject under investigation plus the names of what the investigation holds (artifact titles, entity names). */
  subject: string;
  /** Texts the ledger already holds for this investigation (claim texts, hypothesis texts). */
  held: string[];
  openQuestions: string[];
};

export type GainOptions = {
  /** Tasks under this relevance are off-subject and are not run. Default 0.15. */
  minRelevance?: number;
  /** Tasks under this novelty are already covered by the ledger; skipped when there is other work. Default 0.1. */
  minNovelty?: number;
  limit?: number;
};

const STOP = new Set([
  "the", "and", "for", "that", "this", "with", "from", "which", "whether", "there", "their", "been", "have", "will", "would", "should", "what",
  "when", "where", "who", "how", "into", "onto", "about", "after", "before", "between", "under", "over", "then", "than", "them", "they", "its",
  "are", "was", "were", "any", "all", "each", "every", "some", "more", "most", "other", "such", "also", "only", "very", "can", "may", "might",
  "investigate", "investigation", "examine", "check", "find", "verify", "confirm", "search", "read", "look", "identify", "determine", "establish",
  "held", "artifact", "artifacts", "source", "sources", "evidence", "claim", "claims", "document", "documents", "record", "records", "ledger",
  "task", "complete", "completed", "done", "named", "names", "shows", "states", "whether", "using", "within", "against", "through",
]);

export function gainTerms(text: string): Set<string> {
  const terms = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}-]+/u)) {
    const term = raw.replace(/^-+|-+$/g, "");
    if (term.length < 3 || STOP.has(term)) continue;
    terms.add(term.length > 5 && term.endsWith("s") ? term.slice(0, -1) : term);
  }
  return terms;
}

export function scoreTask(task: Pick<PlannedTask, "objective" | "done">, context: GainContext): GainScore {
  // Relevance is judged on the objective (where the task points); novelty on the objective plus
  // the completion criterion (what evidence it would bring in).
  const focus = gainTerms(task.objective);
  const terms = gainTerms(`${task.objective} ${task.done ?? ""}`);
  if (terms.size === 0) return { relevance: 0, novelty: 0, gain: 0, terms: 0, focus: 0 };
  const anchor = gainTerms(`${context.subject} ${context.openQuestions.join(" ")}`);
  const held = gainTerms(context.held.join(" "));
  let relevant = 0;
  let novel = 0;
  for (const term of focus) if (anchor.has(term)) relevant += 1;
  for (const term of terms) if (!held.has(term) && !anchor.has(term)) novel += 1;
  const relevance = focus.size === 0 ? 0 : relevant / focus.size;
  // Novelty is measured over the terms that are not the subject itself: naming the subject again is not new.
  const nonAnchor = [...terms].filter((term) => !anchor.has(term)).length;
  const novelty = nonAnchor === 0 ? 0 : novel / nonAnchor;
  // Novelty carries most of the weight: restating what is held, however on-subject, adds little;
  // relevance gates it so off-subject novelty is not mistaken for yield.
  const measurable = task.done ? 0.1 : 0;
  const gain = Math.min(1, relevance * (0.25 + 0.75 * novelty) + measurable);
  return { relevance: round(relevance), novelty: round(novelty), gain: round(gain), terms: terms.size, focus: focus.size };
}

export function rankTasks<T extends Pick<PlannedTask, "objective" | "done">>(tasks: T[], context: GainContext, options?: GainOptions): { ranked: RankedTask<T>[]; skipped: SkippedTask<T>[] } {
  const minRelevance = options?.minRelevance ?? 0.15;
  const minNovelty = options?.minNovelty ?? 0.1;
  const scored = tasks.map((task) => ({ task, score: scoreTask(task, context) }));
  const skipped: SkippedTask<T>[] = [];
  let candidates = scored.filter((item) => {
    // Two words are not enough to judge drift; short tasks run and are measured by their outcome.
    if (item.score.focus >= 3 && item.score.relevance < minRelevance) {
      skipped.push({ ...item, reason: `off-subject: relevance ${item.score.relevance} is below ${minRelevance}` });
      return false;
    }
    return true;
  });
  const covered = candidates.filter((item) => item.score.novelty < minNovelty && item.score.terms > 1);
  if (covered.length > 0 && covered.length < candidates.length) {
    for (const item of covered) skipped.push({ ...item, reason: `already held: novelty ${item.score.novelty} is below ${minNovelty}` });
    candidates = candidates.filter((item) => !covered.includes(item));
  }
  candidates.sort((a, b) => b.score.gain - a.score.gain);
  if (options?.limit !== undefined && candidates.length > options.limit) {
    for (const item of candidates.slice(options.limit)) skipped.push({ ...item, reason: `beyond the limit of ${options.limit} branches` });
    candidates = candidates.slice(0, options.limit);
  }
  return { ranked: candidates.map((item, index) => ({ ...item, rank: index + 1 })), skipped };
}

/**
 * A budget shared by gain: a 0.9 branch gets more than a 0.3 branch, and a branch that gets
 * anything gets at least the floor. The shares never add up to more than the total: when the
 * total cannot give every branch the floor, the lowest-gain branches get 0 and do not run.
 */
export function allocateTurns(total: number, gains: number[], floor = 2): number[] {
  const shares = gains.map(() => 0);
  const funded = floor > 0 ? Math.min(gains.length, Math.floor(total / floor)) : gains.length;
  const chosen = gains
    .map((gain, index) => ({ gain, index }))
    .sort((a, b) => b.gain - a.gain || a.index - b.index)
    .slice(0, funded);
  const sum = chosen.reduce((acc, item) => acc + item.gain, 0);
  for (const item of chosen) {
    shares[item.index] = Math.max(floor, Math.floor(sum === 0 ? total / chosen.length : (total * item.gain) / sum));
  }
  // Lifting a small share to the floor can overshoot; the excess comes back from the largest shares.
  for (let excess = shares.reduce((acc, share) => acc + share, 0) - total; excess > 0; excess -= 1) {
    const largest = shares.indexOf(Math.max(...shares));
    shares[largest] = (shares[largest] ?? 0) - 1;
  }
  return shares;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
