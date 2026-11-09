import type { AsOf, Dossier, Investigation, SearchHit } from "./types";

async function fail(response: Response): Promise<never> {
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  throw new Error(body?.message ?? `Request failed (${response.status}).`);
}

function query(asOf: AsOf): string {
  const params = new URLSearchParams();
  if (asOf.recordedAt) params.set("recordedAt", new Date(asOf.recordedAt).toISOString());
  if (asOf.validTime) params.set("validTime", asOf.validTime);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const api = {
  async investigations(): Promise<Investigation[]> {
    const response = await fetch("/api/investigations");
    if (!response.ok) return fail(response);
    return response.json() as Promise<Investigation[]>;
  },

  async create(title: string): Promise<Investigation> {
    const response = await fetch("/api/investigations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Investigation>;
  },

  async retitle(id: string, title: string): Promise<Investigation> {
    const response = await fetch(`/api/investigations/${id}/title`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Investigation>;
  },

  async dossier(id: string, asOf: AsOf): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}${query(asOf)}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async search(id: string, q: string, asOf: AsOf, filter?: { kind?: string; status?: string }): Promise<SearchHit[]> {
    const params = new URLSearchParams(query(asOf).replace(/^\?/, ""));
    if (q) params.set("q", q);
    if (filter?.kind) params.set("kind", filter.kind);
    if (filter?.status) params.set("status", filter.status);
    const response = await fetch(`/api/investigations/${id}/search?${params.toString()}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<SearchHit[]>;
  },

  async exportArchive(id: string): Promise<unknown> {
    const response = await fetch(`/api/investigations/${id}/export`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<unknown>;
  },

  async tombstone(id: string, targetId: string, targetKind: "artifact" | "claim" | "entity"): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/tombstones`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetId, targetKind }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async merge(id: string, entityIds: string[], label: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/identities`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entityIds, label }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async split(id: string, mergeId: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/identities/${mergeId}/split`, { method: "POST" });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },

  async dropText(id: string, input: { title: string; text: string; validFrom: string | null }): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/drop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) return fail(response);
    const body = (await response.json()) as { dossier: Dossier };
    return body.dossier;
  },

  async dropFile(id: string, file: File, validFrom: string | null): Promise<Dossier> {
    const form = new FormData();
    form.set("file", file);
    if (validFrom) form.set("validFrom", validFrom);
    const response = await fetch(`/api/investigations/${id}/drop`, { method: "POST", body: form });
    if (!response.ok) return fail(response);
    const body = (await response.json()) as { dossier: Dossier };
    return body.dossier;
  },

  async contradict(id: string, claimId: string, otherClaimId: string): Promise<Dossier> {
    const response = await fetch(`/api/investigations/${id}/contradictions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ claimId, otherClaimId }),
    });
    if (!response.ok) return fail(response);
    return response.json() as Promise<Dossier>;
  },
};
