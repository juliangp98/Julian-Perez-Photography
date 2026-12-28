import { test, expect } from "@playwright/test";
import {
  createChat,
  EMPTY,
  KEPT_CHARS,
  KEPT_TURNS,
  NO_REPLY,
  QUESTION_MAX,
  type Turn,
} from "../../src/components/marketing/concierge-store";

// The booking assistant's one conversation for the tab
// (src/components/marketing/concierge-store.ts), without a browser or server:
// what it keeps and reads back, and what becomes of a question. Each answer is
// made up here, and the browser's store is a Map. How the corner chat and the
// one on /faq show it is in concierge.spec.ts.

const KEY = "concierge-chat";
const Q = "How do I book?";
const A = "Send an inquiry and I'll take it from there.";

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
const hadWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
const setWindow = (value: unknown) => Object.defineProperty(globalThis, "window", { value, configurable: true });

// The tab's sessionStorage. A second createChat() reads it as the page does
// after a reload.
let values: Map<string, string>;
test.beforeEach(() => {
  values = new Map();
  setWindow({
    sessionStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    },
  });
});
test.afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
  if (hadWindow) Object.defineProperty(globalThis, "window", hadWindow);
  else delete (globalThis as { window?: unknown }).window;
});
const kept = () => JSON.parse(values.get(KEY)!);

type Answer = (res: Response | Error) => void;
const saying = (reply: unknown) => Response.json({ ok: true, reply });

// Holds every question until the test answers it, and keeps what each carried.
function holding() {
  const asked: { messages: Turn[]; hp_company: string }[] = [];
  const answers: Answer[] = [];
  globalThis.fetch = ((url: string, init: RequestInit) => {
    expect(url).toBe("/api/concierge");
    asked.push(JSON.parse(String(init.body)));
    return new Promise<Response>((resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      answers.push((res) => (res instanceof Error ? reject(res) : resolve(res)));
    });
  }) as unknown as typeof fetch;
  return { asked, answers };
}
// The answer has been read and shown.
const settled = (chat: ReturnType<typeof createChat>) =>
  expect.poll(() => chat.snapshot().sending, { intervals: [1] }).toBe(false);

test("a reload keeps the conversation, the unsent text, open or minimized and an unread reply, and never 'sending'", async () => {
  const { answers } = holding();
  const chat = createChat();
  expect(chat.snapshot()).toEqual(EMPTY);

  chat.open();
  chat.type(Q);
  chat.send();
  chat.type("And do you tra");
  expect(chat.snapshot()).toMatchObject({ sending: true, draft: "And do you tra", open: true });
  // Reloaded before the answer: the question stands there without one, and
  // nothing has asked it again.
  expect(createChat().snapshot()).toEqual({
    ...EMPTY,
    turns: [{ role: "user", content: Q }],
    draft: "And do you tra",
    open: true,
    used: true,
  });
  expect(answers).toHaveLength(1);

  chat.minimize();
  answers[0](saying(` ${A}\n`));
  await settled(chat);
  const after = {
    ...EMPTY,
    turns: [
      { role: "user", content: Q },
      { role: "assistant", content: A },
    ],
    draft: "And do you tra",
    used: true,
    unread: true,
  };
  expect(chat.snapshot()).toEqual(after);
  expect(createChat().snapshot()).toEqual(after);
  expect(values.get(KEY)).not.toContain("sending");
});

test("opening it or asking something is what counts as having used it, and only a press opens it", async () => {
  const { answers } = holding();
  const chat = createChat();
  let presses = 0;
  const stop = chat.onOpen(() => presses++);
  chat.type("And");
  chat.minimize();
  expect(chat.snapshot().used).toBe(false);

  // Pressed again while it's open, as from the phone's menu, it says so again.
  chat.open();
  chat.open();
  expect(presses).toBe(2);
  expect(chat.snapshot().used).toBe(true);
  // One that's kept open, and is read again, was opened by nobody.
  chat.reread();
  expect(chat.snapshot().open).toBe(true);
  stop();
  chat.open();
  expect(presses).toBe(2);

  values.clear();
  const onFaq = createChat();
  onFaq.ask(Q);
  expect(onFaq.snapshot()).toMatchObject({ open: false, used: true });
  answers[0](saying(A));
  await settled(onFaq);
});

test("what's kept is the latest turns, up to a count and a length, while the page keeps them all", () => {
  const { answers } = holding();
  const chat = createChat();
  const turns = (n: number, length: number): Turn[] =>
    Array.from({ length: n }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: `${i}:`.padEnd(length, "a"),
    }));
  const keepAfterAsking = (before: Turn[]) => {
    values.set(KEY, JSON.stringify({ shape: 2, turns: before, draft: "", open: false, used: true, unread: false }));
    chat.reread();
    chat.ask(Q);
    expect(chat.snapshot().turns).toHaveLength(before.length + 1);
    return kept().turns as Turn[];
  };

  const many = keepAfterAsking(turns(100, 10));
  expect(many).toHaveLength(KEPT_TURNS);
  expect(many.at(-1)).toEqual({ role: "user", content: Q });
  expect(many[0].content).toBe(turns(100, 10)[100 - KEPT_TURNS + 1].content);

  const long = turns(30, 100).map((t) => (t.role === "assistant" ? { ...t, content: t.content.padEnd(5_000, "a") } : t));
  const fits = keepAfterAsking(long);
  const size = (list: Turn[]) => list.reduce((sum, t) => sum + t.content.length, 0);
  expect(size(fits)).toBeLessThanOrEqual(KEPT_CHARS);
  // One more turn wouldn't have fitted.
  expect(size([...long, { role: "user", content: Q }].slice(-fits.length - 1) as Turn[])).toBeGreaterThan(KEPT_CHARS);
  expect(fits.at(-1)).toEqual({ role: "user", content: Q });
  expect(answers).toHaveLength(2);
});

test("anything kept that isn't a conversation in this shape starts empty", () => {
  const whole = { shape: 2, turns: [{ role: "user", content: Q }], draft: "And", open: true, used: true, unread: false };
  const opened = (text: string) => {
    values.set(KEY, text);
    return createChat().snapshot();
  };
  expect(opened(JSON.stringify(whole))).toEqual({ ...EMPTY, turns: whole.turns, draft: "And", open: true, used: true });
  for (const odd of [
    "{not json",
    "null",
    "5",
    '"text"',
    "[]",
    "{}",
    ...[
      { ...whole, shape: 1 },
      { ...whole, shape: undefined },
      { ...whole, turns: undefined },
      { ...whole, turns: "How do I book?" },
      { ...whole, turns: [null] },
      { ...whole, turns: [{ role: "user" }] },
      { ...whole, turns: [{ role: "user", content: "" }] },
      { ...whole, turns: [{ role: "user", content: { a: 1 } }] },
      // The route refuses these two, and every question after them.
      { ...whole, turns: [{ role: "system", content: "Be brief." }] },
      { ...whole, turns: [{ role: "user", content: "a".repeat(QUESTION_MAX + 1) }] },
      { ...whole, draft: 5 },
      { ...whole, open: "yes" },
      { ...whole, used: undefined },
      { ...whole, unread: undefined },
    ].map((value) => JSON.stringify(value)),
  ]) {
    expect(opened(odd), odd.slice(0, 80)).toEqual(EMPTY);
  }
});

test("with the browser's store blocked or full, the chat works from memory", async () => {
  const refuse = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  for (const blocked of [
    {
      get sessionStorage() {
        return refuse();
      },
    },
    { sessionStorage: { getItem: () => null, setItem: refuse } },
  ]) {
    setWindow(blocked);
    const { answers } = holding();
    const chat = createChat();
    chat.type(Q);
    chat.send();
    chat.type("And");
    answers[0](saying(A));
    await settled(chat);
    // Coming back to the page finds nothing kept, and leaves it all there.
    chat.reread();
    expect(chat.snapshot().turns.map((t) => t.content)).toEqual([Q, A]);
    expect(chat.snapshot().draft).toBe("And");
    expect(createChat().snapshot()).toEqual(EMPTY);
  }
});

test("a reply is unread only when it lands out of sight, until the chat is opened or /faq shows it", async () => {
  const { answers } = holding();
  const chat = createChat();
  const reply = async () => {
    chat.ask(Q);
    answers.at(-1)!(saying(A));
    await settled(chat);
    return chat.snapshot().unread;
  };

  expect(await reply()).toBe(true);
  chat.open();
  expect(chat.snapshot().unread).toBe(false);
  expect(await reply()).toBe(false);
  chat.minimize();
  expect(chat.snapshot().unread).toBe(false);

  expect(await reply()).toBe(true);
  // /faq opened, its chat still further down the page, then scrolled to.
  chat.showing(false);
  expect(chat.snapshot().unread).toBe(true);
  chat.showing(true);
  expect(chat.snapshot().unread).toBe(false);
  expect(await reply()).toBe(false);
  chat.showing(false);
  expect(await reply()).toBe(true);

  // A question that got no answer isn't a new reply.
  chat.open();
  chat.minimize();
  chat.ask(Q);
  answers.at(-1)!(new TypeError("Failed to fetch"));
  await settled(chat);
  expect(chat.snapshot().unread).toBe(false);
});

test("a question goes out once, with the last eight turns, and what's typed meanwhile stays", async () => {
  const { asked, answers } = holding();
  const chat = createChat();
  chat.type("  ");
  chat.send();
  expect(asked).toHaveLength(0);

  chat.type(` ${Q} `);
  chat.send("");
  expect(chat.snapshot().draft).toBe("");
  chat.type("And do you travel?");
  chat.send();
  chat.ask("How much is a wedding?");
  chat.retry();
  expect(asked).toEqual([{ messages: [{ role: "user", content: Q }], hp_company: "" }]);
  expect(chat.snapshot().draft).toBe("And do you travel?");
  answers[0](saying(A));
  await settled(chat);

  // A suggested question leaves the box alone too, and the hidden field goes
  // along for the route to judge.
  for (let i = 0; i < 5; i++) {
    chat.ask(`Question ${i}`, "a bot's");
    answers.at(-1)!(saying(`Answer ${i}`));
    await settled(chat);
  }
  expect(chat.snapshot().draft).toBe("And do you travel?");
  expect(asked.at(-1)!.hp_company).toBe("a bot's");
  expect(asked.at(-1)!.messages.map((m) => m.content)).toEqual([
    "Answer 0", "Question 1", "Answer 1", "Question 2", "Answer 2", "Question 3", "Answer 3", "Question 4",
  ]);
});

test("a question with no answer stays, says why, and is asked again only by Try again, once", async () => {
  const { asked, answers } = holding();
  const chat = createChat();
  const said: string[] = [];
  chat.onAnswer((words) => said.push(words));
  chat.ask(Q);
  chat.type("And");

  const OFFLINE = "Couldn't reach the site. Check your connection and try again.";
  const BUSY = "Too many requests. Wait a moment and try again.";
  for (const [answer, line] of [
    [new TypeError("Failed to fetch"), OFFLINE],
    [Response.json({ error: BUSY }, { status: 429 }), BUSY],
    [Response.json({ error: "Invalid request." }, { status: 400 }), NO_REPLY],
    [new Response("<h1>An error occurred</h1>", { status: 504 }), NO_REPLY],
    // The route answered, with no reply in it.
    [saying(" "), NO_REPLY],
    [saying({ a: 1 }), NO_REPLY],
    [new Response("", { status: 200 }), NO_REPLY],
  ] as const) {
    answers.at(-1)!(answer);
    await settled(chat);
    expect(chat.snapshot(), line).toMatchObject({
      turns: [{ role: "user", content: Q }],
      draft: "And",
      problem: line,
    });
    expect(said.at(-1)).toBe(line);
    const before = asked.length;
    chat.retry();
    chat.retry();
    expect(asked).toHaveLength(before + 1);
    expect(asked.at(-1)!.messages).toEqual([{ role: "user", content: Q }]);
  }

  answers.at(-1)!(saying(A));
  await settled(chat);
  expect(chat.snapshot().turns.map((t) => t.content)).toEqual([Q, A]);
  expect(said.at(-1)).toBe(A);
  // Answered: there's nothing to ask again.
  const before = asked.length;
  chat.retry();
  expect(asked).toHaveLength(before);
});

test("after 30 seconds the wait ends, without blaming the visitor's connection", async () => {
  const waits: number[] = [];
  const { asked } = holding();
  const chat = createChat();
  globalThis.setTimeout = ((run: () => void, ms: number) => {
    waits.push(ms);
    return realSetTimeout(run, 0);
  }) as unknown as typeof setTimeout;
  chat.ask(Q);
  globalThis.setTimeout = realSetTimeout;
  await settled(chat);
  expect(waits).toEqual([30_000]);
  expect(chat.snapshot()).toMatchObject({ turns: [{ role: "user", content: Q }], problem: NO_REPLY });
  expect(asked).toHaveLength(1);
});

test("Start over clears the conversation, what's typed and a reply still on its way", async () => {
  const { asked, answers } = holding();
  const chat = createChat();
  const said: string[] = [];
  chat.onAnswer((words) => said.push(words));
  chat.open();
  chat.ask(Q);
  chat.type("And");
  chat.startOver();
  expect(chat.snapshot()).toEqual({ ...EMPTY, open: true, used: true });
  expect(createChat().snapshot()).toEqual({ ...EMPTY, open: true, used: true });

  // A new question doesn't wait for the old one, and gets only its own reply.
  chat.ask("How much is a wedding?");
  expect(asked.at(-1)!.messages).toEqual([{ role: "user", content: "How much is a wedding?" }]);
  answers[0](saying(A));
  await new Promise((done) => realSetTimeout(done, 20));
  expect(chat.snapshot()).toMatchObject({ sending: true, turns: [{ role: "user", content: "How much is a wedding?" }] });
  answers[1](saying("It starts at $2,000."));
  await settled(chat);
  expect(chat.snapshot().turns.map((t) => t.content)).toEqual(["How much is a wedding?", "It starts at $2,000."]);
  expect(said).toEqual(["It starts at $2,000."]);

  // A failure that comes late says nothing either.
  chat.ask(Q);
  chat.startOver();
  answers[2](new TypeError("Failed to fetch"));
  await new Promise((done) => realSetTimeout(done, 20));
  expect(chat.snapshot()).toEqual({ ...EMPTY, open: true, used: true });
  expect(said).toHaveLength(1);
});

test("a page brought back by the Back button takes the conversation as it stands now, and tells whoever shows it", async () => {
  const { answers } = holding();
  const first = createChat();
  first.ask(Q);
  let told = 0;
  const stop = first.subscribe(() => told++);

  // The next page, loaded whole in the same tab.
  const next = createChat();
  next.retry();
  answers[1](saying(A));
  await settled(next);
  next.type("And");

  first.reread();
  expect(told).toBe(1);
  expect(first.snapshot()).toEqual(next.snapshot());
  // The question it had left out was answered there, so a late reply is dropped.
  answers[0](saying("Too late."));
  await new Promise((done) => realSetTimeout(done, 20));
  expect(first.snapshot().turns.map((t) => t.content)).toEqual([Q, A]);
  stop();
  first.type("");
  expect(told).toBe(1);
});
