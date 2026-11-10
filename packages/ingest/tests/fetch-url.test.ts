import { afterEach, describe, expect, test, vi } from "vitest";
import { FetchUrlError, assertFetchableUrl, fetchRemotePage, htmlToText } from "../src/fetch-url.js";

// Name resolution and the network are scripted: a host answers with the addresses listed here, and
// only the URLs a test routes are reachable.
const dns = vi.hoisted(() => ({ answers: new Map<string, string[]>(), asked: [] as string[] }));
vi.mock("node:dns/promises", () => ({
  lookup: async (host: string) => {
    dns.asked.push(host);
    const addresses = dns.answers.get(host);
    if (!addresses) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  },
}));

function route(routes: Record<string, () => Response>): string[] {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const url = String(input);
    calls.push(url);
    const reply = routes[url];
    if (!reply) throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
    return reply();
  });
  return calls;
}

const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } });
const page = (body: string) => () => new Response(body, { status: 200, headers: { "content-type": "text/html" } });

afterEach(() => {
  vi.unstubAllGlobals();
  dns.answers.clear();
  dns.asked.length = 0;
});

describe("fetch-url", () => {
  test("strips HTML to readable text", () => {
    const text = htmlToText("<html><body><h1>Northline</h1><p>Memo body.</p></body></html>");
    expect(text).toContain("Northline");
    expect(text).toContain("Memo body.");
  });

  test("blocks private hosts by default", () => {
    expect(() => assertFetchableUrl("http://127.0.0.1/test")).toThrow(/blocked/);
    expect(assertFetchableUrl("http://127.0.0.1/test", true).hostname).toBe("127.0.0.1");
  });

  test("the block list covers mapped, unique-local, link-local, unspecified and carrier-grade addresses", () => {
    const blocked = [
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]:8787/",
      "http://[::ffff:192.168.0.1]/",
      "http://[::127.0.0.1]/",
      "http://[64:ff9b::10.0.0.1]/",
      "http://0.0.0.0:8787/",
      "http://[::]/",
      "http://[fd00::1]/",
      "http://[fe80::1]/",
      "http://100.64.0.1/",
      "http://100.127.255.254/",
      "http://169.254.169.254/latest/meta-data/",
      "http://172.31.0.5/",
      "http://2130706433/",
      "http://localhost./",
    ];
    for (const url of blocked) {
      expect(() => assertFetchableUrl(url), url).toThrow(/blocked/);
      expect(assertFetchableUrl(url, true).protocol, url).toBe("http:");
    }
    // Public literals, a mapped public address, and a name that merely starts like a private range pass this stage.
    for (const url of ["http://93.184.216.34/", "http://100.128.0.1/", "http://[2606:2800:220:1::1]/", "http://[::ffff:93.184.216.34]/", "http://10.example.com/"]) {
      expect(assertFetchableUrl(url).protocol, url).toBe("http:");
    }
    expect(() => assertFetchableUrl("ftp://example.org/a")).toThrow(/Only http and https/);
    try {
      assertFetchableUrl("not a url");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FetchUrlError);
      expect((error as FetchUrlError).kind).toBe("refused");
    }
  });

  test("a host that resolves to a private address is refused before any request is made", async () => {
    dns.answers.set("intranet.example", ["93.184.216.34", "192.168.0.10"]);
    const calls = route({});
    await expect(fetchRemotePage("http://intranet.example/wiki")).rejects.toMatchObject({ kind: "refused", message: expect.stringMatching(/resolves to a private/) });
    expect(calls).toEqual([]);
  });

  test("a redirect is checked like the first URL: one that lands on a private address is refused, not followed", async () => {
    dns.answers.set("public.example", ["93.184.216.34"]);
    dns.answers.set("rebound.example", ["10.0.0.7"]);
    const calls = route({
      "http://public.example/a": redirect("http://127.0.0.1:1234/v1/models"),
      "http://public.example/b": redirect("http://rebound.example/secret"),
      "http://public.example/c": redirect("file:///etc/passwd"),
    });
    await expect(fetchRemotePage("http://public.example/a")).rejects.toMatchObject({ kind: "refused", message: expect.stringMatching(/blocked/) });
    await expect(fetchRemotePage("http://public.example/b")).rejects.toMatchObject({ kind: "refused", message: expect.stringMatching(/resolves to a private/) });
    await expect(fetchRemotePage("http://public.example/c")).rejects.toMatchObject({ kind: "refused" });
    expect(calls).toEqual(["http://public.example/a", "http://public.example/b", "http://public.example/c"]);
  });

  test("a public redirect is followed, and the page is recorded under the URL it ended at", async () => {
    dns.answers.set("public.example", ["93.184.216.34"]);
    dns.answers.set("www.public.example", ["93.184.216.35"]);
    route({
      "http://public.example/notice": redirect("https://www.public.example/notice"),
      "https://www.public.example/notice": page("<html><title>Kite-4 notice</title><body><p>Withdrawn in 1981.</p></body></html>"),
    });
    const fetched = await fetchRemotePage("http://public.example/notice");
    expect(fetched.url).toBe("http://public.example/notice");
    expect(fetched.finalUrl).toBe("https://www.public.example/notice");
    expect(fetched.title).toBe("Kite-4 notice");
    expect(fetched.text).toContain("Withdrawn in 1981.");
    expect(dns.asked).toEqual(["public.example", "www.public.example"]);
  });

  test("a redirect chain longer than the cap is abandoned as a failed fetch", async () => {
    dns.answers.set("loop.example", ["93.184.216.34"]);
    const calls = route({ "http://loop.example/": redirect("http://loop.example/") });
    await expect(fetchRemotePage("http://loop.example/")).rejects.toMatchObject({ kind: "failed", message: expect.stringMatching(/5 redirects/) });
    expect(calls).toHaveLength(6);
  });

  test("an unreachable or unresolvable host is a failed fetch that names the cause", async () => {
    dns.answers.set("down.example", ["93.184.216.34"]);
    route({});
    await expect(fetchRemotePage("http://down.example/")).rejects.toMatchObject({ kind: "failed", message: "Could not reach down.example: ECONNREFUSED." });
    await expect(fetchRemotePage("http://nowhere.example/")).rejects.toMatchObject({ kind: "failed", message: "Could not resolve nowhere.example." });
  });

  test("allowPrivate skips every address check, on the first URL and on redirects", async () => {
    const calls = route({
      "http://127.0.0.1:9000/start": redirect("http://internal.example/page"),
      "http://internal.example/page": page("<p>Internal page body.</p>"),
    });
    const fetched = await fetchRemotePage("http://127.0.0.1:9000/start", { allowPrivate: true });
    expect(fetched.finalUrl).toBe("http://internal.example/page");
    expect(calls).toHaveLength(2);
    expect(dns.asked).toEqual([]);
  });
});
