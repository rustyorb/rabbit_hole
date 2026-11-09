export type Citation = {
  fromId: string;
  toId: string;
};

export type CitationReport = {
  cycles: string[][];
  statement: string;
};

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
