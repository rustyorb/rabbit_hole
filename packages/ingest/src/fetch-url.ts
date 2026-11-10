const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

/**
 * Why a URL was not retrieved. `refused`: the URL is invalid, not http(s), or points at a private
 * address, so the request itself was wrong. `failed`: the fetch did not produce a page.
 */
export class FetchUrlError extends Error {
  constructor(
    readonly kind: "refused" | "failed",
    message: string,
  ) {
    super(message);
  }
}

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
    throw new FetchUrlError("refused", "URL is not valid.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new FetchUrlError("refused", "Only http and https URLs can be retrieved.");
  }
  if (!allowPrivate && isPrivateHost(parsed.hostname)) {
    throw new FetchUrlError("refused", "Private or local URLs are blocked. Set RABBIT_FETCH_ALLOW_PRIVATE=1 to override.");
  }
  return parsed;
}

export async function fetchRemotePage(url: string, options?: { allowPrivate?: boolean }): Promise<FetchedPage> {
  const allowPrivate = options?.allowPrivate === true;
  const parsed = assertFetchableUrl(url, allowPrivate);
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  // Redirects are followed by hand so every hop gets the same address check as the first URL.
  // The check resolves the name and the fetch then resolves it again, so a DNS answer that changes
  // between the two (rebinding) is not caught. Closing that gap needs the connection pinned to the
  // address that was checked, which this does not do.
  let current = parsed;
  let response: Response;
  for (let hop = 0; ; hop += 1) {
    if (!allowPrivate) await assertPublicResolution(current.hostname);
    try {
      response = await fetch(current.toString(), {
        redirect: "manual",
        headers: {
          "user-agent": "RABBIT//HOLE fetch (foundation)",
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8",
        },
        signal,
      });
    } catch (error) {
      throw new FetchUrlError("failed", describeFailure(current, error));
    }
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (!location) break;
    await response.body?.cancel().catch(() => undefined);
    if (hop >= MAX_REDIRECTS) throw new FetchUrlError("failed", `Gave up after ${MAX_REDIRECTS} redirects.`);
    let next: URL;
    try {
      next = new URL(location, current);
    } catch {
      throw new FetchUrlError("failed", "The page redirected to something that is not a URL.");
    }
    current = assertFetchableUrl(next.toString(), allowPrivate);
  }
  if (!response.ok) throw new FetchUrlError("failed", `Fetch failed (${response.status}).`);
  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  const reader = response.body?.getReader();
  if (!reader) throw new FetchUrlError("failed", "Fetch returned no body.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    let step: { done: boolean; value?: Uint8Array | undefined };
    try {
      step = await reader.read();
    } catch (error) {
      throw new FetchUrlError("failed", describeFailure(current, error));
    }
    if (step.done) break;
    if (!step.value) continue;
    total += step.value.byteLength;
    if (total > MAX_BYTES) throw new FetchUrlError("failed", `Response exceeds ${MAX_BYTES} bytes.`);
    chunks.push(step.value);
  }
  const bytes = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
  const title = pageTitleFromUrl(current);
  let text = "";
  if (contentType.includes("text/html") || contentType.includes("application/xhtml")) {
    text = htmlToText(bytes.toString("utf8"));
  } else if (contentType.startsWith("text/") || contentType.includes("json")) {
    text = bytes.toString("utf8").trim();
  }
  const finalUrl = current.toString();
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

function describeFailure(url: URL, error: unknown): string {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return `No answer from ${url.host} within ${TIMEOUT_MS / 1000} seconds.`;
  }
  const cause = error instanceof Error ? (error.cause as { code?: unknown; message?: unknown } | undefined) : undefined;
  const detail =
    typeof cause?.code === "string" ? cause.code : typeof cause?.message === "string" ? cause.message : error instanceof Error ? error.message : "unknown error";
  return `Could not reach ${url.host}: ${detail}.`;
}

function isPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (lower === "localhost" || lower.endsWith(".localhost")) return true;
  return isPrivateAddress(lower);
}

/**
 * True for an IP literal that is loopback, private, link-local, unique-local, carrier-grade NAT or
 * unspecified, or an IPv6 form that embeds such an IPv4 address (mapped, compatible, NAT64).
 * A name that is not an IP literal is not judged here; it is resolved and each answer is.
 */
export function isPrivateAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return isPrivateIpv4(v4);
  const v6 = parseIpv6(address);
  if (!v6) return false;
  const [first = 0] = v6;
  if (v6.every((group) => group === 0)) return true;
  if (v6.slice(0, 7).every((group) => group === 0) && v6[7] === 1) return true;
  if ((first & 0xfe00) === 0xfc00) return true;
  if ((first & 0xffc0) === 0xfe80 || (first & 0xffc0) === 0xfec0) return true;
  const embedded: Ipv4 = [(v6[6] ?? 0) >> 8, (v6[6] ?? 0) & 0xff, (v6[7] ?? 0) >> 8, (v6[7] ?? 0) & 0xff];
  const mapped = v6.slice(0, 5).every((group) => group === 0) && (v6[5] === 0xffff || v6[5] === 0);
  const nat64 = first === 0x64 && v6[1] === 0xff9b && v6.slice(2, 6).every((group) => group === 0);
  return (mapped || nat64) && isPrivateIpv4(embedded);
}

type Ipv4 = [number, number, number, number];

function isPrivateIpv4([a, b]: Ipv4): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 192 && b === 168;
}

function parseIpv4(text: string): Ipv4 | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return null;
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0];
}

/** Eight 16-bit groups, or null when the text is not an IPv6 literal. */
function parseIpv6(text: string): number[] | null {
  let source = text.split("%")[0] ?? "";
  if (!source.includes(":")) return null;
  const lastColon = source.lastIndexOf(":");
  const tail = source.slice(lastColon + 1);
  if (tail.includes(".")) {
    // A dotted IPv4 tail ("::ffff:127.0.0.1") is the last two groups written another way.
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    source = `${source.slice(0, lastColon + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = source.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 0 : missing !== 0) return null;
  const groups = [...head, ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"), ...rest];
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/i.test(group))) return null;
  return groups.map((group) => parseInt(group, 16));
}

/** Resolves a host name and refuses it when any address it answers with is private. IP literals were judged already. */
async function assertPublicResolution(hostname: string): Promise<void> {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (parseIpv4(host) || parseIpv6(host)) return;
  // Loaded on first use, like zlib in archive.ts, so the browser bundle that shares this barrel never needs it.
  const { lookup } = await import("node:dns/promises");
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new FetchUrlError("failed", `Could not resolve ${host}.`);
  }
  if (addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new FetchUrlError("refused", `${host} resolves to a private or local address, which is blocked. Set RABBIT_FETCH_ALLOW_PRIVATE=1 to override.`);
  }
}
