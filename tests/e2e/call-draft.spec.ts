import { test, expect } from "@playwright/test";
import { CallDraft } from "../../src/components/admin/call-draft";

// The discovery call's autosave (src/components/admin/call-draft.ts) without a
// browser or server: each answer is made up here, and the clock is moved by
// hand. What the Call tab shows of it is in discovery-call.spec.ts.

type Save = { notes?: string; answers: Record<string, string>; base: string; writer: string; seq: number };

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
test.afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
});

// The saves asked for, in order, each waiting for its answer (null for none),
// and the one timer that's set.
function setUp() {
  const saves: { call: Save; answer: (res: Response | null) => Promise<void> }[] = [];
  const settle = () => new Promise<void>((resolve) => void realSetTimeout(resolve, 0));
  globalThis.fetch = ((_url: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      saves.push({
        call: (JSON.parse(String(init.body)) as { call: Save }).call,
        answer: async (res) => {
          if (res) resolve(res);
          else reject(new TypeError("Failed to fetch"));
          await settle();
        },
      });
    })) as typeof fetch;
  let timer: { run: () => void; ms: number } | null = null;
  globalThis.setTimeout = ((run: () => void, ms: number) => {
    timer = { run, ms };
    return timer;
  }) as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((id: unknown) => {
    if (id === timer) timer = null;
  }) as typeof clearTimeout;
  return {
    saves,
    waits: () => timer?.ms ?? null,
    // The timer's time comes.
    tick: async () => {
      const due = timer;
      timer = null;
      due?.run();
      await settle();
    },
  };
}

const saved = (at: string) => Response.json({ ok: true, savedAt: at });
const signedOut = () => Response.json({ error: "Not authorized." }, { status: 401 });

test("signed out: what's typed is kept and tried again until it saves, in order, under one line that stays up", async () => {
  const { saves, waits, tick } = setUp();
  const draft = new CallDraft("p1", { savedAt: "2026-12-24T10:00:00Z", notes: "First" });
  const states: string[] = [];
  draft.subscribe(() => states.push(draft.snapshot().state));

  draft.setNotes("First. Second");
  expect(waits()).toBe(1500);
  await tick();
  await saves[0].answer(signedOut());
  expect(draft.snapshot()).toMatchObject({ state: "signed-out", notes: "First. Second" });
  expect(draft.busy()).toBe(true);

  // Tried again by itself, and what's typed meanwhile goes on top.
  expect(waits()).toBe(5000);
  states.length = 0;
  await tick();
  draft.setNotes("First. Second. Third");
  draft.setAnswer("people.how-met", "In college");
  await saves[1].answer(signedOut());
  expect(new Set(states)).toEqual(new Set(["signed-out"]));

  // Signed in again: the next try saves the lot, newest words last.
  await tick();
  expect(saves[2].call).toMatchObject({
    notes: "First. Second. Third",
    answers: { "people.how-met": "In college" },
    base: "2026-12-24T10:00:00Z",
  });
  await saves[2].answer(saved("2026-12-24T10:05:00Z"));
  expect(draft.snapshot()).toMatchObject({ state: "saved", lastSaved: "2026-12-24T10:05:00Z", notes: "First. Second. Third" });
  expect(draft.busy()).toBe(false);
  expect(draft.hasPending()).toBe(false);
  expect(waits()).toBeNull();
  expect(saves.map((s) => s.call.seq)).toEqual([1, 2, 3]);
  expect(new Set(saves.map((s) => s.call.writer)).size).toBe(1);
});

test("one save goes out at a time, and words typed during it go in the next, on top of what it saved", async () => {
  const { saves, tick } = setUp();
  const draft = new CallDraft("p1");
  draft.setNotes("One");
  await tick();
  draft.setNotes("One. Two");
  const flushed = draft.flush();
  await tick();
  expect(saves).toHaveLength(1);
  await saves[0].answer(saved("2026-12-24T10:00:00Z"));
  expect(saves).toHaveLength(2);
  expect(saves[1].call).toMatchObject({ notes: "One. Two", base: "2026-12-24T10:00:00Z", seq: 2 });
  await saves[1].answer(saved("2026-12-24T10:00:02Z"));
  expect(await flushed).toBe(true);
});

test("each way a save fails: no answer, a server error or too many requests is tried again, a refusal waits for the next change, and a newer save elsewhere or a deleted project stops this copy", async () => {
  for (const [answer, state, wait] of [
    [null, "error", 5000],
    [new Response("<h1>An error occurred</h1>", { status: 504 }), "error", 5000],
    [Response.json({ error: "Couldn't save the notes. Try again." }, { status: 500 }), "error", 5000],
    [Response.json({ error: "Too many requests." }, { status: 429 }), "error", 5000],
    [Response.json({ error: "Invalid request." }, { status: 400 }), "rejected", null],
    [Response.json({ error: "Saved somewhere else." }, { status: 409 }), "conflict", null],
    [Response.json({ error: "That project isn't here anymore." }, { status: 404 }), "gone", null],
  ] as const) {
    const { saves, waits, tick } = setUp();
    const draft = new CallDraft("p1");
    draft.setNotes("Kept");
    await tick();
    await saves[0].answer(answer);
    expect(draft.snapshot(), state).toMatchObject({ state, notes: "Kept" });
    expect(draft.hasPending(), state).toBe(true);
    expect(waits(), state).toBe(wait);
    draft.setNotes("Kept, and more");
    // Only a copy that lost to a newer one, or whose project is gone, stops.
    expect(waits(), state).toBe(["conflict", "gone"].includes(state) ? null : 1500);
    expect(draft.snapshot().notes, state).toBe("Kept, and more");
  }
});
