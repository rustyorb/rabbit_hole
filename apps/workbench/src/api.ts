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

  async search(id: string, q: string, asOf: AsOf): Promise<SearchHit[]> {
    const params = new URLSearchParams(query(asOf).replace(/^\?/, ""));
    params.set("q", q);
    const response = await fetch(`/api/investigations/${id}/search?${params.toString()}`);
    if (!response.ok) return fail(response);
    return response.json() as Promise<SearchHit[]>;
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
