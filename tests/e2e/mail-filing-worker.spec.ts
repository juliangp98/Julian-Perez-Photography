import { test, expect } from "@playwright/test";
import { mailFiling, POST_LIMIT } from "../../workers/mail-filing/worker.mjs";
import { DIRECT_MAX_BYTES } from "../../src/lib/email/inbound";

// The Email Worker on julian@ (workers/mail-filing/worker.mjs), driven with a
// stand-in for Cloudflare's message and a stubbed fetch: every message goes on
// to Gmail first, then to the site, with Cloudflare's check and the envelope
// as headers; a long one is cut and marked; a busy or broken site gets one
// retry, and a final failure one report to Sentry, with no address in it.
// Pure, no browser.

const ENV = {
  SITE_URL: "https://site.example",
  FILING_SECRET: "a-filing-secret-of-thirty-two-chars-x",
  FORWARD_TO: "julian.gmail@example.com",
  SENTRY_DSN: "https://key123@o1.ingest.example/42",
};
const AUTH = "mx.cloudflare.net; dkim=pass header.d=example.com; spf=pass smtp.mailfrom=a@example.com; dmarc=pass";
const RAW = "From: Avery <avery@example.com>\r\nTo: julian@julianperezphotography.com\r\nSubject: Our date\r\n\r\nIs June free?";

type Call = { url: string; init: RequestInit };

function fakeMessage(raw: Uint8Array | string, o: { failForward?: boolean; failRead?: boolean } = {}) {
  const bytes = typeof raw === "string" ? new TextEncoder().encode(raw) : raw;
  const forwards: string[] = [];
  const state = { read: 0, cancelled: false };
  let at = 0;
  const raw$ = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (o.failRead) return controller.error(new Error("stream broke"));
      if (at >= bytes.length) return controller.close();
      const chunk = bytes.subarray(at, at + 65_536);
      at += chunk.length;
      state.read += chunk.length;
      controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  const message = {
    from: "bounce@example.com",
    to: "julian@julianperezphotography.com",
    headers: new Headers({ "authentication-results": AUTH }),
    raw: raw$,
    rawSize: bytes.length,
    forward: async (to: string) => {
      forwards.push(to);
      if (o.failForward) throw new Error("forward failed");
    },
  };
  return { message, forwards, state };
}

// fetch answers in turn: a status, or "network" for a thrown error.
function stubFetch(answers: (number | "network")[]) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes("/envelope/")) return new Response("{}", { status: 200 });
    const answer = answers.shift() ?? 200;
    if (answer === "network") throw new TypeError("fetch failed");
    return new Response(JSON.stringify({ ok: true, reason: answer === 200 ? "filed" : "" }), { status: answer });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original), posts: () => calls.filter((c) => c.url.endsWith("/api/email/direct")) };
}

const header = (c: Call, name: string) => (c.init.headers as Record<string, string>)[name];

test("the limit a message is cut at is under what the site reads", () => {
  expect(POST_LIMIT).toBeLessThan(DIRECT_MAX_BYTES);
});

test("forwards to Gmail first, then hands the whole message to the site with Cloudflare's check", async () => {
  const f = stubFetch([200]);
  const logs: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => logs.push(args.join(" "));
  try {
    const { message, forwards } = fakeMessage(RAW);
    await mailFiling.email(message, ENV);
    expect(forwards).toEqual([ENV.FORWARD_TO]);
    const [post] = f.posts();
    expect(post.url).toBe("https://site.example/api/email/direct");
    expect(post.init.redirect).toBe("manual");
    expect(header(post, "Authorization")).toBe(`Bearer ${ENV.FILING_SECRET}`);
    expect(header(post, "Content-Type")).toBe("message/rfc822");
    expect(header(post, "X-Auth-Results")).toBe(AUTH);
    expect(header(post, "X-Envelope-To")).toBe("julian@julianperezphotography.com");
    expect(header(post, "X-Raw-Size")).toBe(String(new TextEncoder().encode(RAW).length));
    expect(header(post, "X-Mail-Truncated")).toBeUndefined();
    expect(new TextDecoder().decode(post.init.body as Uint8Array)).toBe(RAW);
    // No report on success, and the log carries none of the message.
    expect(f.calls.filter((c) => c.url.includes("/envelope/"))).toEqual([]);
    expect(logs.join("\n")).not.toMatch(/avery|julian@|Our date|June/i);
  } finally {
    console.log = log;
    f.restore();
  }
});

test("a message over the limit is read up to it, cut and marked, and still forwarded whole", async () => {
  const f = stubFetch([200]);
  try {
    const big = new Uint8Array(POST_LIMIT + 300_000).fill(65);
    const { message, forwards, state } = fakeMessage(big);
    await mailFiling.email(message, ENV);
    expect(forwards).toEqual([ENV.FORWARD_TO]);
    const [post] = f.posts();
    expect((post.init.body as Uint8Array).byteLength).toBe(POST_LIMIT);
    expect(header(post, "X-Mail-Truncated")).toBe("1");
    expect(state.cancelled).toBe(true);
    expect(state.read).toBeLessThan(big.length);
  } finally {
    f.restore();
  }
});

test("a busy or unreachable site gets one retry; a refusal none; a final failure one report", async () => {
  for (const [answers, posts] of [
    [[503, 200], 2],
    [["network", 200], 2],
    [[401], 1],
    [[302], 1],
    [[500, 500], 2],
  ] as [(number | "network")[], number][]) {
    const f = stubFetch([...answers]);
    try {
      await mailFiling.email(fakeMessage(RAW).message, ENV);
      expect(f.posts(), String(answers)).toHaveLength(posts);
      const reports = f.calls.filter((c) => c.url.includes("/envelope/"));
      const failed = !String(answers.at(-1)).startsWith("2");
      expect(reports, String(answers)).toHaveLength(failed ? 1 : 0);
      if (failed) {
        expect(reports[0].url).toBe("https://o1.ingest.example/api/42/envelope/?sentry_key=key123&sentry_version=7");
        expect(String(reports[0].init.body)).not.toMatch(/avery|julian@|Our date/i);
      }
    } finally {
      f.restore();
    }
  }
});

test("without its settings it only forwards; a broken read is reported; a failed forward still files, then fails", async () => {
  let f = stubFetch([]);
  try {
    const { message, forwards } = fakeMessage(RAW);
    await mailFiling.email(message, { ...ENV, FILING_SECRET: "" });
    expect(forwards).toEqual([ENV.FORWARD_TO]);
    expect(f.calls).toEqual([]);
  } finally {
    f.restore();
  }

  f = stubFetch([]);
  try {
    const { message, forwards } = fakeMessage(RAW, { failRead: true });
    await mailFiling.email(message, ENV);
    expect(forwards).toEqual([ENV.FORWARD_TO]);
    expect(f.posts()).toEqual([]);
    expect(f.calls.filter((c) => c.url.includes("/envelope/"))).toHaveLength(1);
  } finally {
    f.restore();
  }

  f = stubFetch([200]);
  try {
    const { message } = fakeMessage(RAW, { failForward: true });
    await expect(mailFiling.email(message, ENV)).rejects.toThrow("forward failed");
    expect(f.posts()).toHaveLength(1);
  } finally {
    f.restore();
  }
});
