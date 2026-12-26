// Runs what can wait until the page has nothing more pressing to do: at the
// browser's next idle moment, or after 2 seconds in Safari, which has no idle
// callback. Gives back a cancel. This file imports nothing, since it comes with
// every page.
const NO_IDLE_CALLBACK_WAIT_MS = 2_000;

export function whenQuiet(run: () => void): () => void {
  if (typeof window.requestIdleCallback !== "function") {
    const timer = setTimeout(run, NO_IDLE_CALLBACK_WAIT_MS);
    return () => clearTimeout(timer);
  }
  const idle = window.requestIdleCallback(run);
  return () => window.cancelIdleCallback(idle);
}
