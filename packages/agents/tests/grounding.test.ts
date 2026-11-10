import { describe, expect, test } from "vitest";
import { groundedIn } from "../src/grounding.js";

const MEMO = "Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978.";
// What the tools returned in one real task: list_artifacts, then read_artifact, then search.
const OBSERVED = [
  "3c493135-aa3c-45d3-b6e1-9b46fb19956f Northline memo sha256=adc162d53ca9 bytes=82",
  `Artifact 3c493135-aa3c-45d3-b6e1-9b46fb19956f title=Northline memo sha256=adc162d53ca9110ae8c7072fad678e670be17c5e\n${MEMO}`,
  `claim 146a283b-adc6-4eff-98d9-46206bd5bde3 source_documented ${MEMO}`,
  "Harbor Station paid the carrier on 14 March 1978.",
].join("\n");

describe("groundedIn", () => {
  test("the observation's own words are retrieved, whatever the punctuation, case or line breaks", () => {
    expect(groundedIn(MEMO, OBSERVED)).toBe(true);
    expect(groundedIn("northline instruments shipped the **Kite-4** relay\nto Harbor Station on 12 March 1978", OBSERVED)).toBe(true);
  });

  test("a lead-in naming where the text came from does not unmake it (gpt-5-nano, claude-haiku-5-5)", () => {
    // Under the old rule (the first 80 characters must be in an observation) each of these, marked retrieved
    // by the model, was recorded as unverified, and the tribunal's briefs told the adjudicator nobody had read the memo.
    expect(groundedIn(`Northline memo (3c493135-aa3c-45d3-b6e1-9b46fb19956f) states: '${MEMO}'`, OBSERVED)).toBe(true);
    expect(groundedIn(`The Northline memo artifact (3c493135-aa3c-45d3-b6e1-9b46fb19956f, sha256 adc162d5...) states: ${MEMO}`, OBSERVED)).toBe(true);
    expect(groundedIn(`A ledger claim (146a283b-adc6-4eff-98d9-46206bd5bde3, status source_documented) carries the same statement: ${MEMO}`, OBSERVED)).toBe(true);
    expect(groundedIn(`Northline memo artifact states: '${MEMO}'`, OBSERVED)).toBe(true);
    expect(groundedIn(`Northline memo, dated 12 March 1978, states: '${MEMO}'`, OBSERVED)).toBe(true);
    expect(groundedIn(`Search returned a source_documented claim (146a283b-adc6-4eff-98d9-46206bd5bde3) stating ${MEMO}`, OBSERVED)).toBe(true);
    expect(groundedIn(`Reading the held artifact 3c493135-aa3c-45d3-b6e1-9b46fb19956f (Northline memo, sha256 adc162d5...) states: ${MEMO}`, OBSERVED)).toBe(true);
  });

  test("nothing may follow the reported text: an invented ending is not retrieved", () => {
    // The old rule passed this: its first 80 characters are the memo's.
    expect(groundedIn("Northline Instruments shipped the Kite-4 relay to Harbor Station on 12 March 1978 and was funded by Harbor Capital.", OBSERVED)).toBe(false);
    expect(groundedIn(`${MEMO} This confirms the shipper.`, OBSERVED)).toBe(false);
  });

  test("one figure swapped for another that was also observed is not retrieved", () => {
    expect(groundedIn("Northline Instruments shipped the Kite-4 relay to Harbor Station on 14 March 1978.", OBSERVED)).toBe(false);
  });

  test("a lead-in may only name what the observations named", () => {
    // Every word of "Harbor Station memo" was observed, but never as that phrase: there is no such memo.
    expect(groundedIn(`Harbor Station memo states: ${MEMO}`, OBSERVED)).toBe(false);
    expect(groundedIn(`Harbor Capital's funding memo states: ${MEMO}`, OBSERVED)).toBe(false);
    expect(groundedIn(`Artifact 99999999-aaaa-bbbb-cccc-000000000000 states: ${MEMO}`, OBSERVED)).toBe(false);
  });

  test("a lead-in that negates what follows is not a report of it", () => {
    expect(groundedIn(`The Northline memo does not state: ${MEMO}`, OBSERVED)).toBe(false);
    expect(groundedIn(`No artifact states: ${MEMO}`, OBSERVED)).toBe(false);
  });

  test("a summary, a paraphrase, and a short fragment behind a lead-in are not retrieved", () => {
    expect(groundedIn("Search results for funding: no explicit funding source identified in the available artifacts.", OBSERVED)).toBe(false);
    expect(groundedIn("Northline sent the Kite-4 relay to Harbor Station in March 1978.", OBSERVED)).toBe(false);
    expect(groundedIn("The Northline memo states: Harbor Station", OBSERVED)).toBe(false);
    expect(groundedIn("", OBSERVED)).toBe(false);
  });
});
