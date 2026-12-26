import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import { ANSWER_MAX, tooLongMessage } from "../../src/lib/answer-limit";
import { FORM_TIMEOUT_MS } from "../../src/lib/post-json";
import { answersWithin, sameAnswers } from "../../src/lib/project-files";
import { tooLongAnswer } from "../../src/lib/questionnaire-input";
import { getQuestionnaire } from "../../src/lib/questionnaires";
import { siteSettingsFallback } from "../../src/lib/site-settings-data";
import { SMS_WAIT_MS, sendSms, textableNumber } from "../../src/lib/sms";
import { newKeyDetails } from "../../src/lib/triage";
import type { SendForms } from "./support/send-forms";

// What the inquiry and the questionnaire share on the server: the alert and
// the confirmation that go once however often a form is sent, how long a
// submit waits, whether answers are there already, the line for a text too
// long, who a text goes to, and the assessment's details the alert hasn't
// shown. Run without a browser or server; the alerts go to a stand-in in a
// process of their own (support/send-forms.ts). What the routes do with all
// of it is in inquire.spec.ts, inquiry-triage.spec.ts and
// questionnaire-api.spec.ts.

type Went = { sent: "now"; id: string } | { sent: "before" } | { sent: "no"; error: string };
type Sent = {
  results: { keys: { alert?: string; confirmation?: string }; alert: Went }[];
  sent: { alert: string | null }[];
  reports: { message: string; tags: unknown }[];
  content?: { settings: string; serviceName: string };
  waited?: number;
};

async function send(input: SendForms): Promise<Sent> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/send-forms.ts", JSON.stringify(input)],
    { timeout: 30_000 },
  );
  return JSON.parse(stdout) as Sent;
}

test.describe("a form sent twice", () => {
  const sendId = "6f0b2f6e-6f3d-4a55-9d2e-0f7f3a1c2b4d";
  const form = { sendId, name: "Avery Lane", email: "avery@example.com", service: "weddings", message: "Is June open?" };

  test("the same words under the same id go once, and an alert that went before isn't reported", async () => {
    // Posted in another order, with the honeypot and an empty key, it says the
    // same.
    const { message, ...rest } = form;
    const again = { hp_company: "", key: "", message, ...rest };
    const { results, sent, reports } = await send({ alerts: [{ posted: form }, { posted: again }] });
    expect(results.map((r) => r.alert)).toEqual([{ sent: "now", id: "email-1" }, { sent: "before" }]);
    expect(results[1].keys).toEqual(results[0].keys);
    expect(results[0].keys.alert).not.toBe(results[0].keys.confirmation);
    expect(sent).toHaveLength(1);
    expect(sent[0].alert).toMatch(/^[0-9a-f-]{36}$/);
    expect(reports).toEqual([]);
  });

  test("changed words, or the project's link this time, are another alert, whatever id they came under", async () => {
    const { results, sent } = await send({
      alerts: [
        { posted: form },
        { posted: { ...form, message: "Is July open?" } },
        { posted: form, trusted: true },
        { posted: { ...form, sendId: "0c9c5d0e-1c0a-4f6d-8a64-2b8f5b7f9a10" } },
      ],
    });
    expect(results.map((r) => r.alert.sent)).toEqual(["now", "now", "now", "now"]);
    expect(new Set(results.map((r) => r.keys.alert)).size).toBe(4);
    expect(sent).toHaveLength(4);
  });

  test("a form with no id always sends, with no key and no header of its own", async () => {
    const bare = { ...form, sendId: undefined };
    const { results, sent } = await send({ alerts: [{ posted: bare }, { posted: bare }] });
    expect(results.map((r) => r.alert.sent)).toEqual(["now", "now"]);
    expect(results.map((r) => r.keys)).toEqual([{}, {}]);
    expect(sent).toEqual([{ alert: null }, { alert: null }]);
  });

  test("one Resend refused can be sent again, and blames the visitor's address only when that's what was refused", async () => {
    const { results, reports } = await send({
      alerts: [
        { posted: form, refused: "Invalid `reply_to` field. The email address needs to follow the `email@example.com` format." },
        { posted: form, refused: "API key is invalid" },
        { posted: form },
      ],
    });
    expect(results.map((r) => r.alert)).toEqual([
      { sent: "no", error: "The email address doesn't appear to be valid. Please double-check and try again." },
      { sent: "no", error: "Could not send right now. Email studio@example.com directly." },
      { sent: "now", id: "email-1" },
    ]);
    expect(reports.map((r) => r.tags)).toEqual(Array(2).fill({ route: "inquire", stage: "owner-email" }));
  });
});

test.describe("how long a submit takes", () => {
  test("Studio is waited for 5 seconds, then the code's own content stands in", async () => {
    const { content, waited } = await send({ service: "weddings" });
    expect(content).toEqual({ settings: siteSettingsFallback.contactEmail, serviceName: "Weddings" });
    expect(waited).toBeGreaterThanOrEqual(4_900);
    expect(waited).toBeLessThan(7_000);
  });

  test("both routes end before the form gives up on them", () => {
    for (const route of ["inquire", "questionnaire"]) {
      const code = readFileSync(join(__dirname, `../../src/app/api/${route}/route.tsx`), "utf8");
      // Next reads it only as a number written out.
      const seconds = Number(/^export const maxDuration = (\d+);$/m.exec(code)?.[1]);
      expect(seconds, route).toBe(60);
      expect(seconds * 1000, route).toBeLessThan(FORM_TIMEOUT_MS);
    }
  });
});

test.describe("answers that are there already", () => {
  const json = (answers: Record<string, unknown>) => JSON.stringify(answers);
  const stored = json({ email: "avery@example.com", vibe: "Relaxed", extras: ["Album", "Prints"], notes: "" });

  test("are when every one posted is there word for word, whatever else is", () => {
    expect(answersWithin(json({ vibe: "Relaxed" }), stored)).toBe(true);
    expect(answersWithin(json({ extras: ["Album", "Prints"], vibe: "Relaxed" }), stored)).toBe(true);
    // One left blank is the same as none.
    expect(answersWithin(json({ vibe: "Relaxed", notes: "", music: " ", colors: [] }), stored)).toBe(true);
  });

  test("aren't when one differs, is new or was taken out, or nothing was said", () => {
    expect(answersWithin(json({ vibe: "relaxed" }), stored)).toBe(false);
    expect(answersWithin(json({ extras: ["Prints", "Album"] }), stored)).toBe(false);
    expect(answersWithin(json({ vibe: "Relaxed", music: "Jazz" }), stored)).toBe(false);
    expect(answersWithin(json({ vibe: "", email: "avery@example.com" }), stored)).toBe(false);
    expect(answersWithin(json({ notes: "" }), stored)).toBe(false);
    expect(answersWithin(json({ vibe: "Relaxed" }), undefined)).toBe(false);
    expect(answersWithin(json({ toString: "x" }), stored)).toBe(false);
  });

  test("are the very same when neither set holds more", () => {
    expect(sameAnswers(stored, json({ vibe: "Relaxed", extras: ["Album", "Prints"], email: "avery@example.com" }))).toBe(true);
    for (const [a, b] of [
      [json({ vibe: "Relaxed" }), stored],
      [stored, json({ vibe: "Relaxed" })],
      [stored, undefined],
    ]) {
      expect(sameAnswers(a, b)).toBe(false);
    }
  });
});

test.describe("a text that's too long", () => {
  const long = "x".repeat(ANSWER_MAX + 1);

  test("is named by its question, and one at the limit isn't too long", () => {
    const weddings = getQuestionnaire("weddings")!;
    const field = weddings.sections.flatMap((s) => s.fields).find((f) => f.type === "textarea")!;
    expect(tooLongAnswer(weddings, { [field.id]: long })).toBe(
      `Your answer to “${field.label}” is too long. Keep it under 5,000 characters.`,
    );
    expect(tooLongAnswer(weddings, { [field.id]: long.slice(1) })).toBeNull();
    // A field the form doesn't have is never named by its id.
    expect(tooLongAnswer(weddings, { made_up: long })).toBe(
      "One of your answers is too long. Keep it under 5,000 characters.",
    );
  });

  test("the inquiry's message too, by the label the form gives its box", () => {
    expect(tooLongMessage(long)).toBe(
      "Your answer to “Tell me about your vision” is too long. Keep it under 5,000 characters.",
    );
    expect(tooLongMessage(long.slice(1))).toBeNull();
    const form = readFileSync(join(__dirname, "../../src/components/forms/InquiryForm.tsx"), "utf8");
    expect(form).toContain("label={INQUIRY_MESSAGE_LABEL}");
  });
});

test.describe("a text message", () => {
  const TWILIO = { TWILIO_ACCOUNT_SID: "AC0", TWILIO_AUTH_TOKEN: "token", TWILIO_PHONE_FROM: "+15555550100", TWILIO_BASE_URL: "http://twilio.test" };
  const PHONE = "(703) 555-1234";
  const BODY = "Thanks, Avery. Your wedding inquiry is in my inbox.";
  const real = { fetch: globalThis.fetch, log: console.log, warn: console.warn, env: { ...process.env } };
  let logged: string[] = [];

  test.beforeEach(() => {
    logged = [];
    console.log = console.warn = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
    Object.assign(process.env, TWILIO);
  });
  test.afterEach(() => {
    Object.assign(console, { log: real.log, warn: real.warn });
    globalThis.fetch = real.fetch;
    for (const name of Object.keys(TWILIO)) {
      if (real.env[name] === undefined) delete process.env[name];
      else process.env[name] = real.env[name];
    }
  });

  test("goes to US and Canadian numbers only", () => {
    for (const raw of [PHONE, "+1 703 555 1234", "17035551234", "703.555.1234"]) {
      expect(textableNumber(raw), raw).toBe("+17035551234");
    }
    // Toronto, and Puerto Rico.
    expect(textableNumber("(416) 555-0123")).toBe("+14165550123");
    expect(textableNumber("787-555-0123")).toBe("+17875550123");
    for (const raw of [
      "", "555-1234", "+44 20 7946 0958", "+52 55 1234 5678", "+7 035 551 2345", "(876) 555-1234", "+1 809 555 1234",
      "0123456789", "(703) 155-1234", "(703) 555-1234 ext. 5",
    ]) {
      expect(textableNumber(raw), raw).toBeNull();
    }
  });

  test("that isn't sent is logged without its number or its words", async () => {
    const asked: string[] = [];
    globalThis.fetch = async (url) => {
      asked.push(String(url));
      return new Response(null, { status: 201 });
    };
    await sendSms("+44 20 7946 0958", BODY);
    delete process.env.TWILIO_AUTH_TOKEN;
    await sendSms(PHONE, BODY);
    expect(asked).toEqual([]);
    expect(logged).toHaveLength(2);
    expect(logged.join("\n")).not.toMatch(/7946|0958|555|1234|Avery|inbox/);
  });

  test("Twilio refuses says its code, never its words, which name the number", async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: 21211, message: "The 'To' number +17035551234 is not valid." }), { status: 400 });
    const err = await sendSms(PHONE, BODY).catch((e: Error) => e);
    expect((err as Error).message).toBe("Twilio 400 (code 21211)");
  });

  test("gives up 8 seconds after it started, retries included", async () => {
    let tries = 0;
    let aborted = false;
    globalThis.fetch = (_, init) => {
      if (++tries === 1) return Promise.resolve(new Response(null, { status: 503 }));
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(init.signal!.reason);
        });
      });
    };
    expect(SMS_WAIT_MS).toBe(8_000);
    const started = Date.now();
    const err = await sendSms(PHONE, BODY).catch((e: Error) => e);
    expect((err as Error).name).toBe("DeadlineError");
    expect(Date.now() - started).toBeGreaterThanOrEqual(7_900);
    expect(Date.now() - started).toBeLessThan(9_500);
    expect({ tries, aborted }).toEqual({ tries: 2, aborted: true });
  });
});

test.describe("the assessment's details the alert hasn't shown", () => {
  const shown = [
    "Name: Riley Example",
    "Service: Weddings",
    "Date: October 9, 2027",
    "2027-10-09",
    "Location: Leesburg, VA",
    "Budget: $4,500",
    "A fall wedding at a vineyard for about 120 guests.",
    "Weddings are the core service and the budget fits.",
  ];
  const details = (...keyDetails: string[]) => newKeyDetails({ keyDetails }, shown);

  test("leave out what a row, the summary or a reason says", () => {
    expect(
      details("Date: 2027-10-09", "Date: 10/09/2027", "Wedding on October 9, 2027", "Budget: $4500", "About 120 guests", "Venue in Leesburg, VA"),
    ).toEqual(["Wedding on October 9, 2027", "Venue in Leesburg, VA"]);
  });

  test("keep what's new, a changed date included, each on one line and once", () => {
    expect(
      details(
        "Date: could move to the 16th",
        "Two dogs\nin the ceremony",
        "- Photographer for the rehearsal too",
        "Two dogs in the ceremony",
        "Guests: 10",
        " ",
      ),
    ).toEqual(["Date: could move to the 16th", "Two dogs in the ceremony", "Photographer for the rehearsal too", "Guests: 10"]);
  });

  test("are none when there are none", () => {
    expect(details()).toEqual([]);
  });
});
