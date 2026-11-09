import type { Dossier } from "./types";

export function shortestPath(dossier: Dossier, fromId: string, toId: string): string[] | null {
  if (fromId === toId) return [fromId];
  const adjacency = new Map<string, string[]>();
  for (const edge of dossier.graph.edges) {
    const a = adjacency.get(edge.from) ?? [];
    a.push(edge.to);
    adjacency.set(edge.from, a);
    const b = adjacency.get(edge.to) ?? [];
    b.push(edge.from);
    adjacency.set(edge.to, b);
  }
  const queue: string[] = [fromId];
  const seen = new Set<string>([fromId]);
  const parent = new Map<string, string>();
  while (queue.length > 0) {
    const node = queue.shift()!;
    if (node === toId) {
      const path = [toId];
      let cursor = toId;
      while (parent.has(cursor)) {
        cursor = parent.get(cursor)!;
        path.push(cursor);
      }
      return path.reverse();
    }
    for (const next of adjacency.get(node) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      parent.set(next, node);
      queue.push(next);
    }
  }
  return null;
}

export function edgesOnPath(dossier: Dossier, nodeIds: string[]): Set<string> {
  const onPath = new Set<string>();
  for (let index = 0; index < nodeIds.length - 1; index += 1) {
    const from = nodeIds[index]!;
    const to = nodeIds[index + 1]!;
    const edge = dossier.graph.edges.find(
      (item) => (item.from === from && item.to === to) || (item.from === to && item.to === from),
    );
    if (edge) onPath.add(edge.id);
  }
  return onPath;
}
