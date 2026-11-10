export type Citation = {
  fromId: string;
  toId: string;
};

export type CitationReport = {
  cycles: string[][];
  statement: string;
};

/**
 * Which artifacts are one source for corroboration. Artifacts linked by a citation or a
 * supersession, or acquired from the same URL, share a lineage: a sentence repeated across them
 * is repetition, not independent support. Returns artifact id -> group id (a member's id).
 */
export function sourceGroups(artifacts: { id: string; sourceKey: string | null }[], links: Citation[]): Map<string, string> {
  const parent = new Map<string, string>();
  for (const artifact of artifacts) parent.set(artifact.id, artifact.id);
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const union = (a: string, b: string) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent.set(rootB, rootA);
  };
  for (const link of links) union(link.fromId, link.toId);
  const firstWithKey = new Map<string, string>();
  for (const artifact of artifacts) {
    if (!artifact.sourceKey) continue;
    const first = firstWithKey.get(artifact.sourceKey);
    if (first) union(first, artifact.id);
    else firstWithKey.set(artifact.sourceKey, artifact.id);
  }
  return new Map(artifacts.map((artifact) => [artifact.id, find(artifact.id)]));
}

/** Cycles are reported only across artifacts actually held. Absence of a cycle is not a claim about the outside world. */
export function assessCitations(artifactIds: string[], cites: Citation[]): CitationReport {
  const ids = [...new Set(artifactIds)];
  const adjacency = new Map<string, string[]>();
  for (const id of ids) adjacency.set(id, []);
  for (const cite of cites) {
    const list = adjacency.get(cite.fromId);
    if (!list || !adjacency.has(cite.toId) || cite.fromId === cite.toId) continue;
    list.push(cite.toId);
  }

  const cycles: string[][] = [];
  const seen = new Set<string>();
  for (const start of ids) {
    walk(start, [], new Set(), adjacency, (cycle) => {
      const key = canonical(cycle).join(">");
      if (seen.has(key)) return;
      seen.add(key);
      cycles.push(cycle);
    });
  }

  const statement =
    cycles.length === 0
      ? `No circularity detected among the ${ids.length} artifacts held in this investigation.`
      : `${cycles.length} citation cycle${cycles.length === 1 ? "" : "s"} detected among the ${ids.length} artifacts held in this investigation.`;

  return { cycles, statement };
}

function walk(
  node: string,
  stack: string[],
  onStack: Set<string>,
  adjacency: Map<string, string[]>,
  emit: (cycle: string[]) => void,
): void {
  if (onStack.has(node)) {
    const at = stack.indexOf(node);
    if (at >= 0) emit([...stack.slice(at), node]);
    return;
  }
  onStack.add(node);
  stack.push(node);
  for (const next of adjacency.get(node) ?? []) walk(next, stack, onStack, adjacency, emit);
  stack.pop();
  onStack.delete(node);
}

function canonical(cycle: string[]): string[] {
  const body = cycle[0] === cycle[cycle.length - 1] ? cycle.slice(0, -1) : cycle.slice();
  let best = body;
  for (let index = 1; index < body.length; index += 1) {
    const rotated = [...body.slice(index), ...body.slice(0, index)];
    if (rotated.join(">") < best.join(">")) best = rotated;
  }
  return best;
}
