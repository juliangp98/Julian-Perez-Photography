import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";
import type { NoticeInput, NoticeResult } from "./support/models-notice";

// The email the owner gets when the site's AI models change (changeNotice in
// src/lib/ai/models.ts, sent by noteOwnerOnChange in src/lib/app-settings.ts):
// what changed and what it was, one email a change however many checks see it,
// and none lost when Resend is down. In a process of its own with stand-ins
// for the providers and the store (support/models-notice.ts), so it runs
// without a browser, a server or the test store. How the models are chosen is
// cron-keepalive.spec.ts's.

const OSS = "openai/gpt-oss-120b";
const QWEN = "qwen/qwen3-32b";
const LLAMA = "llama-3.1-8b-instant";
const KIMI = "moonshotai/kimi-k3";
const EYES = "qwen/qwen3.6-27b";
// What a site that had these three wrote before the record kept a time.
const heard = { ok: true, summary: `${OSS} / ${QWEN} / ${EYES}` };
const before = [OSS, QWEN, EYES, LLAMA];
// The same without the main model's family.
const after = [QWEN, EYES, LLAMA];

async function check(input: NoticeInput): Promise<NoticeResult> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/models-notice.ts", JSON.stringify(input)],
    { timeout: 60_000 },
  );
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as NoticeResult;
}
const subjects = (result: NoticeResult) => result.steps.map((s) => s.emails.map((e) => e.subject));

test("the notice names each model that changed and what it was, and leaves the rest as they are", async () => {
  const { steps, reports } = await check({ heard, steps: [{ served: before }, { served: after }, { served: after }] });
  // Nothing changed, a change, and nothing since.
  expect(steps.map((s) => s.emails.length)).toEqual([0, 1, 0]);
  expect(steps[1].emails[0]).toEqual({
    to: "owner@example.com",
    subject: `AI models: now ${QWEN}`,
    text: [
      "The site's AI models changed (daily check).",
      "",
      `Main: ${QWEN} (was ${OSS})`,
      `Fallback: ${LLAMA} (was ${QWEN})`,
      `Images: ${EYES}`,
      "",
      "Nothing to do unless you want different ones: set AI_MODEL, AI_FALLBACK_MODEL or AI_VISION_MODEL.",
    ].join("\n"),
  });
  expect(reports).toEqual([]);
});

test("a change that isn't the main model's is named in the subject, one that goes or comes reads as none", async () => {
  const { steps } = await check({
    heard: { ok: true, summary: `${OSS} / ${LLAMA} / ${EYES}` },
    steps: [{ served: [OSS, KIMI] }, { served: [OSS] }, { served: [OSS, LLAMA] }],
  });
  expect(steps.map((s) => s.emails[0].subject)).toEqual([
    `AI models: fallback now ${KIMI}`,
    "AI models: fallback now none",
    `AI models: fallback now ${LLAMA}`,
  ]);
  const lines = steps.map((s) => s.emails[0].text.split("\n").filter((l) => /^(Main|Fallback):/.test(l)));
  expect(lines).toEqual([
    [`Main: ${OSS}`, `Fallback: ${KIMI} (was ${LLAMA})`],
    [`Main: ${OSS}`, `Fallback: none (was ${KIMI})`],
    [`Main: ${OSS}`, `Fallback: ${LLAMA} (was none)`],
  ]);
});

test("the first choice ever made is recorded without an email", async () => {
  const { steps } = await check({ steps: [{ served: before }] });
  expect(steps[0].emails).toEqual([]);
  expect(steps[0].heard).toMatchObject(heard);
});

test("an email that fails goes the next day, still saying what he last heard, and never again after", async () => {
  const { steps, reports } = await check({
    heard,
    steps: [
      { served: after, resend: "down" },
      { served: after, resend: "down", hoursLater: 25 },
      { served: after, hoursLater: 25 },
      { served: after, hoursLater: 25 },
    ],
  });
  expect(subjects({ steps, reports })).toEqual([[], [], [`AI models: now ${QWEN}`], []]);
  expect(steps[2].emails[0].text).toContain(`Main: ${QWEN} (was ${OSS})`);
  // Three tries each day it failed, and what he last heard stands meanwhile.
  expect(steps.map((s) => s.asked)).toEqual([3, 3, 1, 0]);
  expect(steps[0].heard).toEqual(heard);
  expect(steps[2].heard).toMatchObject({ summary: `${QWEN} / ${LLAMA} / ${EYES}` });
  expect(reports.map((r) => r.tags)).toEqual([
    { route: "owner-notice", stage: "ai-models" },
    { route: "owner-notice", stage: "ai-models" },
  ]);
});

test("models that change again before the email goes are one email, from what he last heard to what they are now", async () => {
  const { steps } = await check({
    heard,
    steps: [{ served: after, resend: "down" }, { served: [KIMI, LLAMA, EYES], hoursLater: 24 }],
  });
  expect(steps[1].emails.map((e) => e.text.split("\n")[2])).toEqual([`Main: ${EYES} (was ${OSS})`]);
  // Back to what he knows before any email went: nothing to tell.
  const back = await check({ heard, steps: [{ served: after, resend: "down" }, { served: before, hoursLater: 24 }] });
  expect(subjects(back)).toEqual([[], []]);
});

test("one email a change: two checks at once, an answer that was lost, and a record that wouldn't save", async () => {
  const together = await check({ heard, steps: [{ served: after, checks: 3 }, { served: after, hoursLater: 25 }] });
  expect(together.steps.map((s) => s.emails.length)).toEqual([1, 0]);
  expect(together.reports).toEqual([]);

  const lost = await check({
    heard,
    steps: [{ served: after, resend: "loses-answer" }, { served: after, hoursLater: 23 }, { served: after, hoursLater: 25 }],
  });
  expect(lost.steps.map((s) => s.emails.length)).toEqual([1, 0, 0]);

  const unsaved = await check({ heard, steps: [{ served: after, recordFails: 2 }, { served: after, hoursLater: 25 }] });
  expect(unsaved.steps.map((s) => s.emails.length)).toEqual([1, 0]);
  expect(unsaved.reports).toEqual([]);
});

test("a change, back, and the same change again within a day are three emails", async () => {
  const { steps } = await check({ heard, steps: [{ served: after }, { served: before }, { served: after }] });
  expect(subjects({ steps, reports: [] })).toEqual([
    [`AI models: now ${QWEN}`],
    [`AI models: now ${OSS}`],
    [`AI models: now ${QWEN}`],
  ]);
});

test("a preview's notice never counts as his: the live site still tells him", async () => {
  const { steps } = await check({ heard, steps: [{ served: after, vercelEnv: "preview" }, { served: after }] });
  expect(steps[0].emails.map((e) => e.to)).toEqual(["preview@example.com"]);
  expect(steps[0].heard).toEqual(heard);
  expect(steps[1].emails.map((e) => e.to)).toEqual(["owner@example.com"]);
});
