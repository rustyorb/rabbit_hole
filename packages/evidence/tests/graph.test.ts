import { describe, expect, test } from "vitest";
import { analyzeGraph, diffDossiers } from "../src/graph.js";
import type { Dossier, GraphEdge, GraphNode } from "../src/types.js";

const node = (id: string, kind: GraphNode["kind"] = "entity"): GraphNode => ({ id, kind, label: id });
const edge = (from: string, to: string, kind = "mentions"): GraphEdge => ({ id: `${from}-${to}`, from, to, kind });

describe("analyzeGraph", () => {
  test("components, degree, isolated, hubs, and bridges", () => {
    // a-b-c chain, c also to d and e (c is a hub and a bridge); f-g pair; h isolated.
    const nodes = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => node(id));
    const edges = [edge("a", "b"), edge("b", "c"), edge("c", "d"), edge("c", "e"), edge("f", "g")];
    const result = analyzeGraph(nodes, edges);
    expect(result.components.map((component) => component.nodeIds)).toEqual([["a", "b", "c", "d", "e"], ["f", "g"], ["h"]]);
    expect(result.degree["c"]).toBe(3);
    expect(result.isolated).toEqual(["h"]);
    expect(result.hubs[0]).toEqual({ id: "c", degree: 3 });
    expect(result.bridges).toEqual(["b", "c"]);
  });

  test("edges to unknown nodes and self-loops are ignored", () => {
    const result = analyzeGraph([node("a"), node("b")], [edge("a", "zzz"), edge("a", "a"), edge("a", "b")]);
    expect(result.degree).toEqual({ a: 1, b: 1 });
    expect(result.bridges).toEqual([]);
  });
});

describe("diffDossiers", () => {
  test("reports added and removed nodes and edges and relabeled claims", () => {
    const base = (nodes: GraphNode[], edges: GraphEdge[], status: string) =>
      ({
        graph: { nodes, edges, analytics: analyzeGraph(nodes, edges) },
        claims: [{ id: "c1", text: "Kite-4 withdrawn in 1981.", epistemic: { status } }],
      }) as unknown as Dossier;
    const before = base([node("c1", "claim"), node("a1", "artifact")], [edge("c1", "a1", "anchored_in")], "source_documented");
    const after = base(
      [node("c1", "claim"), node("a1", "artifact"), node("c2", "claim")],
      [edge("c1", "a1", "anchored_in"), edge("c1", "c2", "contradicts")],
      "contested",
    );
    const diff = diffDossiers(before, after);
    expect(diff.addedNodes.map((item) => item.id)).toEqual(["c2"]);
    expect(diff.removedNodes).toEqual([]);
    expect(diff.addedEdges.map((item) => item.kind)).toEqual(["contradicts"]);
    expect(diff.relabeled).toEqual([{ claimId: "c1", text: "Kite-4 withdrawn in 1981.", before: "source_documented", after: "contested" }]);
    // Reverse direction: the edge is treated as undirected for diffing.
    const reversed = base([node("c1", "claim"), node("a1", "artifact")], [edge("a1", "c1", "anchored_in")], "source_documented");
    expect(diffDossiers(before, reversed).addedEdges).toEqual([]);
  });
});
