import { describe, expect, test } from "vitest";
import { classifyClaim, numericConflict } from "../src/epistemic.js";

const claim = (id: string, text: string, artifactId: string | null) => ({ id, text, artifactId });

describe("classifyClaim", () => {
  test("an anchored claim is source-documented", () => {
    const result = classifyClaim(claim("c1", "The tower used a 400 MHz link.", "a"), {
      claims: [claim("c1", "The tower used a 400 MHz link.", "a")],
      contradictions: [],
    });
    expect(result.status).toBe("source_documented");
    expect(result.rule).toBe("anchor.source_documented");
    expect(result.supportArtifactIds).toEqual(["a"]);
  });

  test("the same proposition in two artifacts is independently corroborated", () => {
    const text = "The relay used a 400 MHz link designated NLI-K4.";
    const claims = [claim("c1", text, "a"), claim("c2", text.toUpperCase(), "b")];
    const result = classifyClaim(claims[0]!, { claims, contradictions: [] });
    expect(result.status).toBe("independently_corroborated");
    expect(result.rule).toBe("lineage.independently_corroborated");
    expect(result.supportArtifactIds.sort()).toEqual(["a", "b"]);
  });

  test("repeating a proposition inside one artifact is not corroboration", () => {
    const text = "The relay used a 400 MHz link.";
    const claims = [claim("c1", text, "a"), claim("c2", `${text}`, "a")];
    const result = classifyClaim(claims[0]!, { claims, contradictions: [] });
    expect(result.status).toBe("source_documented");
    expect(result.supportArtifactIds).toEqual(["a"]);
  });

  test("two artifacts of one source are repetition, and a third independent source still corroborates", () => {
    const text = "The relay used a 400 MHz link designated NLI-K4.";
    const claims = [claim("c1", text, "a"), claim("c2", text, "b")];
    const sourceOf = new Map([["a", "a"], ["b", "a"], ["c", "c"]]);
    const shared = classifyClaim(claims[0]!, { claims, contradictions: [], sourceOf });
    expect(shared.status).toBe("source_documented");
    expect(shared.supportArtifactIds).toEqual(["a"]);
    const withThird = [...claims, claim("c3", text, "c")];
    const corroborated = classifyClaim(withThird[1]!, { claims: withThird, contradictions: [], sourceOf });
    expect(corroborated.status).toBe("independently_corroborated");
    expect(corroborated.supportArtifactIds).toEqual(["b", "c"]);
  });

  test("a recorded contradiction outranks corroboration", () => {
    const text = "Kite-4 was withdrawn in 1981.";
    const claims = [claim("c1", text, "a"), claim("c2", "Kite-4 was withdrawn in 1979.", "b")];
    const result = classifyClaim(claims[0]!, {
      claims,
      contradictions: [{ claimId: "c1", otherClaimId: "c2" }],
    });
    expect(result.status).toBe("contested");
    expect(result.rule).toBe("contradiction.contested");
    expect(result.contradictingClaimIds).toEqual(["c2"]);
  });

  test("the same proposition with a different year is a derived numeric conflict", () => {
    const claims = [
      claim("c1", "Northline Instruments lists Kite-4 as withdrawn in 1981.", "a"),
      claim("c2", "Northline Instruments lists Kite-4 as withdrawn in 1979.", "b"),
    ];
    const result = classifyClaim(claims[0]!, { claims, contradictions: [] });
    expect(result.status).toBe("contested");
    expect(result.rule).toBe("numeric_conflict.contested");
    expect(result.contradictingClaimIds).toEqual(["c2"]);
    expect(numericConflict("The relay used a 400 MHz link.", "The relay used a 400 MHz link.")).toBe(false);
    expect(numericConflict("The relay used a 400 MHz link.", "The relay used a 900 MHz link.")).toBe(true);
    expect(numericConflict("The relay used a 400 MHz link.", "The tower used a 400 MHz link.")).toBe(false);
  });

  test("a numeric conflict with the better-anchored side is contradicted", () => {
    const claims = [
      claim("c1", "Kite-4 was withdrawn in 1981.", "a"),
      claim("c2", "Kite-4 was withdrawn in 1979.", "b"),
      claim("c3", "Kite-4 was withdrawn in 1979.", "c"),
    ];
    const result = classifyClaim(claims[0]!, { claims, contradictions: [] });
    expect(result.status).toBe("contradicted");
    expect(result.rule).toBe("numeric_conflict.contradicted");
  });

  test("a claim with no artifact is hypothetical", () => {
    const result = classifyClaim(claim("c1", "Perhaps the relay never shipped.", null), {
      claims: [claim("c1", "Perhaps the relay never shipped.", null)],
      contradictions: [],
    });
    expect(result.status).toBe("hypothetical");
    expect(result.rule).toBe("unanchored.hypothetical");
  });
});
