import { test, expect } from "@playwright/test";
import { dropKept, keep, readKept, sendFor } from "../../src/components/forms/kept";
import { post as bookingPost } from "../../src/components/admin/booking-post";
import { errorMessage, postForFile, postForm, postJson } from "../../src/lib/post-json";

// What a control says when a post doesn't work (src/lib/post-json.ts), and
// the id a public form's send goes out under (src/components/forms/kept.ts),
// without a browser or server: each answer is made up here. What the forms do
// with them is in inquire.spec.ts, questionnaire-drafts.spec.ts and
// portal-auth.spec.ts, and what the hub's and the portal's controls do is in
// control-lines.spec.ts.

const FALLBACK = "Couldn't save. Try again.";
const SIGNED_OUT = "You're signed out. Sign in again in another tab, then try again.";
const STILL_HERE = "What you typed is still here.";
const TOO_LONG = "That's too long to send. Shorten it and try again.";
const NO_ANSWER = "Couldn't reach the site. Check your connection and try again.";
const UNSURE = "tell whether that went through. Open this page in another tab to check before trying again.";
const WORDS = "They're already on this project.";

const answer = (status: number, body: unknown = { error: WORDS }) => Response.json(body, { status });
const page = (status: number) => new Response("<h1>An error occurred</h1>", { status });

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
test.afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
});

// Answers every post, and keeps what was posted.
function answering(reply: (init: RequestInit) => Promise<Response>) {
  const posts: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    posts.push({ url, init });
    return reply(init);
  }) as typeof fetch;
  return posts;
}
const offline = async () => {
  throw new TypeError("Failed to fetch");
};
// Waits until it's given up on, as a request does.
const never = (init: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init.signal!.addEventListener("abort", () => reject(new DOMException("signal is aborted without reason", "AbortError"))),
  );

test("the line for each answer, in order: signed out, too long, the route's words where they're written for the reader, else the control's own", async () => {
  // Signed out and too long say the same whatever the body holds.
  for (const res of [answer(401), page(401)]) {
    expect(await errorMessage(res, FALLBACK)).toBe(`${SIGNED_OUT} ${STILL_HERE}`);
  }
  expect(await errorMessage(answer(401), FALLBACK, { typed: false })).toBe(SIGNED_OUT);
  for (const res of [answer(413), page(413)]) expect(await errorMessage(res, FALLBACK)).toBe(TOO_LONG);

  for (const status of [404, 409, 422, 429, 502, 503]) {
    expect(await errorMessage(answer(status), FALLBACK), String(status)).toBe(WORDS);
    // The host's own page, or an answer with no words, says nothing useful.
    for (const res of [page(status), answer(status, {}), answer(status, { error: "" }), answer(status, { error: { code: 1 } }), answer(status, null)]) {
      expect(await errorMessage(res, FALLBACK), String(status)).toBe(FALLBACK);
    }
  }
  for (const status of [400, 403, 405, 500, 504]) {
    expect(await errorMessage(answer(status), FALLBACK), String(status)).toBe(FALLBACK);
  }
  // Two more statuses are worded on the routes that write them for a visitor.
  for (const status of [400, 500]) {
    expect(await errorMessage(answer(status), FALLBACK, { visitorWords: true }), String(status)).toBe(WORDS);
    expect(await errorMessage(page(status), FALLBACK, { visitorWords: true }), String(status)).toBe(FALLBACK);
  }
  for (const status of [403, 504]) {
    expect(await errorMessage(answer(status), FALLBACK, { visitorWords: true }), String(status)).toBe(FALLBACK);
  }
  expect(await errorMessage(null, FALLBACK)).toBe(NO_ANSWER);
});

test("a press that mustn't be repeated blind says to look first when nothing says whether it went through, and the usual lines otherwise", async () => {
  for (const [once, line] of [
    ["portal", `I couldn't ${UNSURE}`],
    ["hub", `Couldn't ${UNSURE}`],
  ] as const) {
    // No answer, an answer that broke off, and the host's own page for a route
    // that was cut off.
    expect(await errorMessage(null, FALLBACK, { once }), once).toBe(`${line} ${STILL_HERE}`);
    expect(await errorMessage(null, FALLBACK, { once, typed: false }), once).toBe(line);
    for (const status of [500, 502, 503, 504]) {
      expect(await errorMessage(page(status), FALLBACK, { once, typed: false }), `${once} ${status}`).toBe(line);
    }
    answering(offline);
    expect(await postJson("/api/x", {}, { fallback: FALLBACK, once }), once).toMatchObject({
      status: 0,
      error: `${line} ${STILL_HERE}`,
    });
    // The route's own answer says it didn't happen.
    for (const [res, said] of [
      [answer(500), FALLBACK],
      [answer(502), WORDS],
      [answer(503), WORDS],
      [answer(409), WORDS],
      [answer(400), FALLBACK],
      [page(404), FALLBACK],
      [page(413), TOO_LONG],
      [page(401), `${SIGNED_OUT} ${STILL_HERE}`],
    ] as const) {
      expect(await errorMessage(res, FALLBACK, { once }), `${once} ${res.status}`).toBe(said);
    }
  }
});

test("the booking panel's posts: another payment says to look first, and the rest can be tried again", async () => {
  const none = () => answering(offline);
  none();
  expect(await bookingPost({ action: "payment-add", bookingId: "b" })).toEqual({
    state: "error",
    text: `Couldn't ${UNSURE} ${STILL_HERE}`,
  });
  for (const action of ["payment-edit", "payment-remove", "rename", "unlink"]) {
    none();
    expect(await bookingPost({ action }, false), action).toEqual({ state: "error", text: NO_ANSWER });
  }
});

test("a post sends JSON and hands back the answer, whatever its body", async () => {
  const posts = answering(async () => answer(200, { ok: true, id: "one" }));
  expect(await postJson("/api/x", { a: 1 }, { fallback: FALLBACK })).toEqual({
    ok: true,
    status: 200,
    json: { ok: true, id: "one" },
  });
  expect(posts).toHaveLength(1);
  expect(posts[0].url).toBe("/api/x");
  expect(posts[0].init).toMatchObject({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ a: 1 }),
  });

  // The route has answered, so a body that isn't an object is still a success.
  for (const body of [new Response("", { status: 200 }), page(200), answer(200, null), answer(200, "ok")]) {
    answering(async () => body);
    expect(await postJson("/api/x", {}, { fallback: FALLBACK })).toEqual({ ok: true, status: 200, json: {} });
  }

  // A refusal comes with its line and the rest of what it said.
  answering(async () => answer(409, { error: WORDS, existing: "two" }));
  expect(await postJson("/api/x", {}, { fallback: FALLBACK })).toEqual({
    ok: false,
    status: 409,
    json: { error: WORDS, existing: "two" },
    error: WORDS,
    slow: false,
  });
  answering(async () => answer(401));
  expect(await postJson("/api/x", {}, { fallback: FALLBACK, typed: false })).toMatchObject({ error: SIGNED_OUT });
});

test("no answer has its own line, never the browser's words, and a time limit says it was the limit", async () => {
  answering(offline);
  const nothing = { ok: false, status: 0, json: {}, error: NO_ANSWER };
  expect(await postJson("/api/x", {}, { fallback: FALLBACK })).toEqual({ ...nothing, slow: false });
  expect(await postJson("/api/x", {}, { fallback: FALLBACK, timeoutMs: 5_000 })).toEqual({ ...nothing, slow: false });
  answering(never);
  expect(await postJson("/api/x", {}, { fallback: FALLBACK, timeoutMs: 20 })).toEqual({ ...nothing, slow: true });
});

test("a file comes back as its bytes, or as the same lines", async () => {
  const opts = { fallback: "Couldn't generate the preview. Try again.", visitorWords: true };
  answering(async () => new Response("%PDF-1.4", { status: 200 }));
  const made = await postForFile("/api/plan", {}, opts);
  expect(made.ok && (await made.file.text())).toBe("%PDF-1.4");
  for (const [res, line] of [
    [answer(400), WORDS],
    [answer(429), WORDS],
    [page(504), opts.fallback],
    [page(413), TOO_LONG],
  ] as const) {
    answering(async () => res);
    expect(await postForFile("/api/plan", {}, opts), line).toEqual({ ok: false, error: line });
  }
  answering(offline);
  expect(await postForFile("/api/plan", {}, opts)).toEqual({ ok: false, error: NO_ANSWER });
});

test("the two public forms: the route's words on a 400 and a 500, and a line of their own when nothing answers or it takes too long", async () => {
  answering(async () => answer(400));
  expect(await postForm("/api/inquire", {})).toMatchObject({ ok: false, status: 400, error: WORDS });
  answering(async () => page(500));
  expect(await postForm("/api/inquire", {})).toMatchObject({ error: "Something went wrong. Please try again." });
  answering(offline);
  expect(await postForm("/api/inquire", {})).toMatchObject({
    status: 0,
    error:
      "I couldn't tell whether that went through. Check your connection and send it again. It won't reach me twice. Your answers are still here.",
  });

  // The limit itself, without the wait.
  const waits: number[] = [];
  globalThis.setTimeout = ((run: () => void, ms: number) => {
    waits.push(ms);
    return realSetTimeout(run, 0);
  }) as unknown as typeof setTimeout;
  answering(never);
  expect(await postForm("/api/inquire", {})).toMatchObject({
    status: 0,
    slow: true,
    error:
      "This is taking longer than usual, and your message may already be with me. If you don't get a confirmation email in a few minutes, send it again. Your answers are still here.",
  });
  expect(waits).toEqual([75_000]);
});

test("a send keeps its id while the answers are the same, and any change is a new one", () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const answers = { name: "Avery Lane", message: "A morning by the river." };
  const first = sendFor(null, answers);
  expect(first.id).toMatch(UUID);
  // Read back from the browser's store, as after a reload.
  const kept = JSON.parse(JSON.stringify(first));
  expect(sendFor(kept, { ...answers }).id).toBe(first.id);
  const edited = sendFor(kept, { ...answers, message: "An evening by the river." });
  expect(edited.id).toMatch(UUID);
  expect(edited.id).not.toBe(first.id);
  // Something else under the key is never sent as an id.
  for (const odd of [undefined, {}, { id: "" }, "text"]) {
    expect(sendFor(odd as never, answers).id).toMatch(UUID);
  }
  // A browser without crypto.randomUUID (the site opened without https).
  const real = crypto.randomUUID;
  try {
    Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
    const ids = [sendFor(null, answers).id, sendFor(null, answers).id];
    for (const id of ids) expect(id).toMatch(UUID);
    expect(ids[0]).not.toBe(ids[1]);
  } finally {
    Object.defineProperty(crypto, "randomUUID", { value: real, configurable: true });
  }
});

test("a store that's blocked, full or holds something else reads as empty, and never throws", () => {
  const values = new Map<string, string>();
  const store = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  };
  const had = Object.getOwnPropertyDescriptor(globalThis, "window");
  const setWindow = (value: unknown) => Object.defineProperty(globalThis, "window", { value, configurable: true });
  try {
    setWindow({ localStorage: store, sessionStorage: store });
    keep("session", "a", { one: 1 });
    expect(readKept("session", "a")).toEqual({ one: 1 });
    values.set("b", "{not json");
    expect(readKept("local", "b")).toBeNull();
    dropKept("local", "a", "b");
    expect([...values.keys()]).toEqual([]);

    setWindow({
      get localStorage() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    keep("local", "a", 1);
    expect(readKept("local", "a")).toBeNull();
    dropKept("local", "a");
  } finally {
    if (had) Object.defineProperty(globalThis, "window", had);
    else delete (globalThis as { window?: unknown }).window;
  }
});
