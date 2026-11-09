import type { Dossier, GraphAnalytics, GraphEdge, GraphNode } from "./types.js";

/**
 * components: connected components, largest first.
 * degree: undirected degree per node.
 * isolated: nodes nothing else touches.
 * hubs: highest-degree nodes (max 8, degree >= 2).
 * bridges: articulation points — nodes whose removal would split a component; single points of linkage.
 */
export function analyzeGraph(nodes: GraphNode[], edges: GraphEdge[]): GraphAnalytics {
  const ids = new Set(nodes.map((node) => node.id));
  const adjacency = new Map<string, Set<string>>();
  for (const id of ids) adjacency.set(id, new Set());
  for (const edge of edges) {
    if (!ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) continue;
    adjacency.get(edge.from)!.add(edge.to);
    adjacency.get(edge.to)!.add(edge.from);
  }

  const degree: Record<string, number> = {};
  for (const [id, neighbours] of adjacency) degree[id] = neighbours.size;

  const seen = new Set<string>();
  const components: { id: string; nodeIds: string[] }[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    const members: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length > 0) {
      const node = stack.pop()!;
      members.push(node);
      for (const next of adjacency.get(node) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        stack.push(next);
      }
    }
    members.sort();
    components.push({ id: members[0]!, nodeIds: members });
  }
  components.sort((a, b) => b.nodeIds.length - a.nodeIds.length || a.id.localeCompare(b.id));

  const isolated = [...ids].filter((id) => degree[id] === 0).sort();
  const hubs = Object.entries(degree)
    .filter(([, value]) => value >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([id, value]) => ({ id, degree: value }));

  return { components, degree, isolated, hubs, bridges: articulationPoints(adjacency) };
}

/** Tarjan's articulation points, iterative to stay safe on large graphs. */
function articulationPoints(adjacency: Map<string, Set<string>>): string[] {
  const disc = new Map<string, number>();
  const low = new Map<string, number>();
  const parent = new Map<string, string | null>();
  const points = new Set<string>();
  let time = 0;
  for (const root of adjacency.keys()) {
    if (disc.has(root)) continue;
    parent.set(root, null);
    let rootChildren = 0;
    const stack: { node: string; iterator: Iterator<string> }[] = [];
    disc.set(root, time);
    low.set(root, time);
    time += 1;
    stack.push({ node: root, iterator: adjacency.get(root)!.values() });
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const step = frame.iterator.next();
      if (step.done) {
        stack.pop();
        const top = stack[stack.length - 1];
        if (!top) continue;
        low.set(top.node, Math.min(low.get(top.node)!, low.get(frame.node)!));
        if (parent.get(top.node) !== null && low.get(frame.node)! >= disc.get(top.node)!) points.add(top.node);
        if (parent.get(top.node) === null) rootChildren += 1;
        continue;
      }
      const next = step.value;
      if (next === parent.get(frame.node)) continue;
      if (disc.has(next)) {
        low.set(frame.node, Math.min(low.get(frame.node)!, disc.get(next)!));
        continue;
      }
      parent.set(next, frame.node);
      disc.set(next, time);
      low.set(next, time);
      time += 1;
      stack.push({ node: next, iterator: adjacency.get(next)!.values() });
    }
    if (rootChildren > 1) points.add(root);
  }
  return [...points].sort();
}

export type GraphDiff = {
  addedNodes: GraphNode[];
  removedNodes: GraphNode[];
  addedEdges: GraphEdge[];
  removedEdges: GraphEdge[];
  /** Claims whose epistemic status differs between the two snapshots. */
  relabeled: { claimId: string; text: string; before: string | null; after: string | null }[];
};

/** What changed between two projections of the same investigation (two as-of frames). */
export function diffDossiers(before: Dossier, after: Dossier): GraphDiff {
  const beforeNodes = new Map(before.graph.nodes.map((node) => [node.id, node]));
  const afterNodes = new Map(after.graph.nodes.map((node) => [node.id, node]));
  const edgeKey = (edge: GraphEdge) => `${edge.kind}:${[edge.from, edge.to].sort().join("|")}`;
  const beforeEdges = new Map(before.graph.edges.map((edge) => [edgeKey(edge), edge]));
  const afterEdges = new Map(after.graph.edges.map((edge) => [edgeKey(edge), edge]));

  const beforeStatus = new Map(before.claims.map((claim) => [claim.id, claim]));
  const afterStatus = new Map(after.claims.map((claim) => [claim.id, claim]));
  const relabeled: GraphDiff["relabeled"] = [];
  for (const [id, claim] of afterStatus) {
    const previous = beforeStatus.get(id);
    if (!previous) continue;
    if (previous.epistemic.status !== claim.epistemic.status) {
      relabeled.push({ claimId: id, text: claim.text, before: previous.epistemic.status, after: claim.epistemic.status });
    }
  }

  return {
    addedNodes: [...afterNodes.values()].filter((node) => !beforeNodes.has(node.id)),
    removedNodes: [...beforeNodes.values()].filter((node) => !afterNodes.has(node.id)),
    addedEdges: [...afterEdges.entries()].filter(([key]) => !beforeEdges.has(key)).map(([, edge]) => edge),
    removedEdges: [...beforeEdges.entries()].filter(([key]) => !afterEdges.has(key)).map(([, edge]) => edge),
    relabeled,
  };
}
