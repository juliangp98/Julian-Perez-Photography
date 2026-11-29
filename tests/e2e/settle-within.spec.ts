import { test, expect } from "@playwright/test";
import { DeadlineError, settleOrThrow, settleWithin } from "../../src/lib/settle-within";

// Bounded waits (src/lib/settle-within.ts): the inquiry's AI assessment gives
// up quietly at its cutoff, and a storage call fails at its own. Run without a
// browser or server.

const never = <T>() => new Promise<T>(() => {});
const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

test("settleWithin gives the result in time, and null at the cutoff", async () => {
  expect(await settleWithin(Promise.resolve("done"), 50)).toBe("done");
  expect(await settleWithin(never<string>(), 20)).toBeNull();
  expect(await settleWithin(later(200, "late"), 20)).toBeNull();
  await expect(settleWithin(Promise.reject(new Error("broke")), 50)).rejects.toThrow("broke");
});

test("settleOrThrow rejects at the cutoff, and calls onTimeout once", async () => {
  let fired = 0;
  const started = Date.now();
  const err = await settleOrThrow(never<string>(), 30, () => fired++).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(DeadlineError);
  expect((err as Error).name).toBe("DeadlineError");
  expect(Date.now() - started).toBeGreaterThanOrEqual(25);
  expect(fired).toBe(1);
});

test("settleOrThrow's rejection is the DeadlineError even when onTimeout fails the call", async () => {
  // As aborting a Blob call does: the call rejects the moment onTimeout runs.
  let abort: (err: Error) => void = () => {};
  const call = new Promise<string>((_, reject) => {
    abort = reject;
  });
  const err = await settleOrThrow(call, 20, () => abort(new Error("aborted"))).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(DeadlineError);
});

test("settleOrThrow passes a result or failure through, and clears its timer", async () => {
  let fired = 0;
  expect(await settleOrThrow(later(5, "done"), 40, () => fired++)).toBe("done");
  await expect(settleOrThrow(Promise.reject(new Error("broke")), 40, () => fired++)).rejects.toThrow("broke");
  // Past the cutoff, the cleared timer never fires.
  await later(80, null);
  expect(fired).toBe(0);
});
