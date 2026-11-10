/**
 * Whether a finding an agent marked `retrieved` is what a tool actually returned.
 *
 * The rule: the text the finding reports must appear word for word in the observations and must
 * run to the end of the finding. Nothing may follow it, so a true sentence with an invented ending
 * is not `retrieved`, and neither is a true sentence with one figure swapped.
 *
 * A lead-in that says where the text came from may stand in front of it, as real models write one:
 * "The Northline memo artifact (3c493135-…, sha256 adc162d5...) states: …". A lead-in may only
 * name things the observations named. Each of its words is one of:
 *  - a reporting word (states, records, claim, artifact, the …), which carries no content;
 *  - an identifier (anything with a digit in it) that an observation showed, in full or cut short;
 *  - part of a phrase that appears, as that phrase, in an observation: a title, a name.
 * A negation anywhere in the lead-in disqualifies the finding.
 *
 * Words are compared, not characters, so quotation marks, markdown, case and line breaks do not
 * decide the answer. What this does not catch: a lead-in that names the wrong one of the sources
 * that were read. The reported text itself is still exactly what was retrieved.
 */
export function groundedIn(finding: string, observations: string): boolean {
  const words = tokens(finding);
  if (words.length === 0) return false;
  const haystack = ` ${tokens(observations).join(" ")} `;
  const present = (phrase: string[]) => haystack.includes(` ${phrase.join(" ")} `);
  if (present(words)) return true;
  const last = Math.min(LEAD_IN_WORDS, words.length - MIN_REPORTED_WORDS);
  for (let start = 1; start <= last; start += 1) {
    // The earliest start is the longest reported text; a later one only makes the lead-in longer.
    if (present(words.slice(start))) return leadInNamesOnlyWhatWasSeen(words.slice(0, start), haystack, present);
  }
  return false;
}

function leadInNamesOnlyWhatWasSeen(leadIn: string[], haystack: string, present: (phrase: string[]) => boolean): boolean {
  let phrase: string[] = [];
  const phraseSeen = () => {
    const seen = phrase.length === 0 || present(phrase);
    phrase = [];
    return seen;
  };
  for (const word of leadIn) {
    if (NEGATIONS.has(word)) return false;
    if (REPORTING_WORDS.has(word)) {
      if (!phraseSeen()) return false;
    } else if (/\d/.test(word)) {
      if (!phraseSeen()) return false;
      // An identifier is often cut short ("sha256 adc162d5..."): the start of one that was shown is enough.
      if (!haystack.includes(` ${word} `) && !(word.length >= MIN_ID_PREFIX && haystack.includes(` ${word}`))) return false;
    } else {
      phrase.push(word);
    }
  }
  return phraseSeen();
}

/** Long enough for an attribution that carries two full ids; a longer preamble is commentary. */
const LEAD_IN_WORDS = 40;
/** Behind a lead-in, fewer words than this is a fragment that could have come from anywhere. */
const MIN_REPORTED_WORDS = 5;
/** A shortened identifier has to be long enough to point at one thing. */
const MIN_ID_PREFIX = 6;

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

const REPORTING_WORDS = new Set(
  [
    "the a an this that these those it its of in on at to from by for with as per and is was are were be been has have had which who whose there here",
    "according states state stated stating says said say reads read reading records recorded record shows showed show shown notes noted note reports reported report writes wrote written quotes quoted quote",
    "returned returns return found finds find lists listed gives gave yielded yields retrieved retrieves displays displayed output full entire whole",
    "carries carry contains contain containing includes include including holds hold same also following exact exactly directly",
    "verbatim text content contents sentence line passage entry excerpt wording statement statements word words preserved fetched page pages snapshot site url",
    "artifact claim entity source document fragment ledger tool observation search result results hit hits held anchor anchored id title titled named called dated status label labeled labelled marked hash bytes",
  ]
    .join(" ")
    .split(" "),
);

const NEGATIONS = new Set(
  [
    "no not never none neither nor without cannot cant isn wasn doesn didn don won aren weren hasn haven hadn",
    "false untrue incorrect wrong deny denies denied contradict contradicts contradicted refute refutes refuted dispute disputes disputed unlike except",
  ]
    .join(" ")
    .split(" "),
);
