const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 20_000;

export type FetchedPage = {
  url: string;
  finalUrl: string;
  title: string;
  contentType: string;
  bytes: Buffer;
  text: string;
};

export function htmlToText(html: string): string {
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const text = withoutScripts
    .replace(/<\/(p|div|h[1-6]|li|tr|br)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ");
  return text.trim();
}

export function assertFetchableUrl(raw: string, allowPrivate = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error("URL is not valid.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https URLs can be retrieved.");
  }
  if (!allowPrivate && isPrivateHost(parsed.hostname)) {
    throw new Error("Private or local URLs are blocked. Set RABBIT_FETCH_ALLOW_PRIVATE=1 to override.");
  }
  return parsed;
}

export async function fetchRemotePage(url: string, options?: { allowPrivate?: boolean }): Promise<FetchedPage> {
  const parsed = assertFetchableUrl(url, options?.allowPrivate);
  const response = await fetch(parsed.toString(), {
    redirect: "follow",
    headers: {
      "user-agent": "RABBIT//HOLE fetch (foundation)",
      accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Fetch failed (${response.status}).`);
  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Fetch returned no body.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_BYTES) throw new Error(`Response exceeds ${MAX_BYTES} bytes.`);
    chunks.push(value);
  }
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  const title = pageTitleFromUrl(parsed);
  let text = "";
  if (contentType.includes("text/html") || contentType.includes("application/xhtml")) {
    text = htmlToText(bytes.toString("utf8"));
  } else if (contentType.startsWith("text/") || contentType.includes("json")) {
    text = bytes.toString("utf8").trim();
  }
  const finalUrl = response.url || parsed.toString();
  return {
    url: parsed.toString(),
    finalUrl,
    title: titleFromHtml(bytes.toString("utf8")) ?? title,
    contentType,
    bytes,
    text,
  };
}

function pageTitleFromUrl(url: URL): string {
  const host = url.hostname.replace(/^www\./, "");
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${host}${path}`.slice(0, 120);
}

function titleFromHtml(html: string): string | null {
  const match = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  return match?.[1]?.trim().replace(/\s+/g, " ").slice(0, 160) ?? null;
}

function isPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".localhost")) return true;
  if (lower === "[::1]" || lower === "::1") return true;
  if (/^127\./.test(lower)) return true;
  if (/^10\./.test(lower)) return true;
  if (/^192\.168\./.test(lower)) return true;
  if (/^169\.254\./.test(lower)) return true;
  const parts = lower.split(".").map((part) => Number(part));
  if (parts.length === 4 && parts[0] === 172 && parts[1] !== undefined && parts[1] >= 16 && parts[1] <= 31) return true;
  return false;
}
