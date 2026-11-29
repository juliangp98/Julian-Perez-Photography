// Waiting on a promise for a bounded time. settleWithin gives up quietly,
// resolving to null at the cutoff, for a result that only adds to what a route
// does (an AI assessment in an email). settleOrThrow rejects at the cutoff, for
// a call whose caller must know it didn't finish (a storage call). Either way
// the timer is cleared as soon as the race settles.

// Resolves to null if `promise` hasn't settled within `ms`.
export function settleWithin<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// What settleOrThrow rejects with when the cutoff comes first.
export class DeadlineError extends Error {
  name = "DeadlineError";
  constructor(ms: number) {
    super(`No answer within ${ms} ms.`);
  }
}

// Rejects with a DeadlineError if `promise` hasn't settled within `ms`. At the
// cutoff, after rejecting, it calls `onTimeout` (to abort the call behind the
// promise, say), so the rejection is always the DeadlineError.
export function settleOrThrow<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new DeadlineError(ms));
      onTimeout?.();
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
