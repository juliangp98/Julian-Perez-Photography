// How a control posts to one of the site's own routes, and the one line it
// shows when that didn't work. Every route answers an error as
// `{ error: string }` (src/lib/api-route.ts), but the host's own pages (a body
// over its limit, a timeout, a deploy in progress) don't, and a dropped
// connection answers nothing, so what's said is decided here and never the
// browser's own text. Safe in the browser: nothing here reads a server module.

const SIGNED_OUT = "You're signed out. Sign in again in another tab, then try again.";
const STILL_HERE = "What you typed is still here.";
const TOO_LONG = "That's too long to send. Shorten it and try again.";
const NO_ANSWER = "Couldn't reach the site. Check your connection and try again.";
// For a press that mustn't be repeated blind, when nothing says whether it went
// through. It never says to reload, which would lose what's typed on the page.
const UNSURE = "tell whether that went through. Open this page in another tab to check before trying again.";

// The statuses whose words are written for whoever pressed the button: what's
// gone, what changed meanwhile, what was refused and why, slow down, and which
// service didn't answer.
const WORDED = new Set([404, 409, 422, 429, 502, 503]);

export type LineOptions = {
  // False for a control nothing is typed into (a button, a switch): the
  // signed-out line then leaves out what was typed.
  typed?: boolean;
  // True for a route that writes its 400 and 500 words for a visitor: the
  // inquiry, the questionnaire and its plan PDF.
  visitorWords?: boolean;
  // For a control whose route does the same thing again on a second press (a
  // message sent twice, a second entry on a list), or refuses it as if the
  // first had failed. With no answer, or the host's own error page, which a
  // route cut off partway leaves, the line then says to look before trying
  // again: as Julian on the portal, and with no "I" in the hub, where he's the
  // reader.
  once?: "portal" | "hub";
};

// The line for an answer: its status (0 for no answer) and its body as read.
function lineFor(
  status: number,
  body: unknown,
  fallback: string,
  { typed = true, visitorWords = false, once }: LineOptions,
) {
  if (status === 401) return typed ? `${SIGNED_OUT} ${STILL_HERE}` : SIGNED_OUT;
  if (status === 413) return TOO_LONG;
  const error = (body as { error?: unknown } | null)?.error;
  const words = typeof error === "string" && error.trim() ? error : null;
  if (once && (status === 0 || (status >= 500 && !words))) {
    const line = `${once === "portal" ? "I couldn't" : "Couldn't"} ${UNSURE}`;
    return typed ? `${line} ${STILL_HERE}` : line;
  }
  if (status === 0) return NO_ANSWER;
  const shown = WORDED.has(status) || (visitorWords && (status === 400 || status === 500));
  return (shown && words) || fallback;
}

// The line to show for a failed request: `res` is the answer, or null when
// none came. A body that's already been read leaves the fallback. A control
// that got a success with nothing to go on in it (the answer broke off) asks
// for the line with null.
export async function errorMessage(res: Response | null, fallback: string, opts: LineOptions = {}): Promise<string> {
  if (!res) return lineFor(0, null, fallback, opts);
  return lineFor(res.status, await res.json().catch(() => null), fallback, opts);
}

type Json = Record<string, unknown>;

// What a post came to. `status` is 0 when no answer came, and `slow` says the
// time limit ended the wait. `json` is empty for a body that isn't an object.
export type Posted =
  | { ok: true; status: number; json: Json }
  | { ok: false; status: number; json: Json; error: string; slow: boolean };

type PostOptions = LineOptions & {
  // What the control says when nothing better is known.
  fallback: string;
  // How long to wait before giving up. None by default.
  timeoutMs?: number;
};

// Posts `body` as JSON and hands the answer to `read`, or null when none came.
// The time limit covers the whole answer. It's a timer and a controller, not
// AbortSignal.timeout, so a test can move the clock.
async function answerOf<T>(
  url: string,
  body: unknown,
  timeoutMs: number | undefined,
  read: (res: Response) => Promise<T>,
): Promise<{ read: T | null; slow: boolean }> {
  const ctrl = new AbortController();
  let slow = false;
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          slow = true;
          ctrl.abort();
        }, timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    return { read: await read(res), slow: false };
  } catch {
    return { read: null, slow };
  } finally {
    clearTimeout(timer);
  }
}

export async function postJson(
  url: string,
  body: unknown,
  { fallback, timeoutMs, ...opts }: PostOptions,
): Promise<Posted> {
  const { read, slow } = await answerOf(url, body, timeoutMs, async (res) => {
    // Once the status is in, the route has answered: a body that breaks off or
    // isn't JSON reads as empty.
    const json: unknown = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, json: json && typeof json === "object" ? (json as Json) : {} };
  });
  if (!read) return { ok: false, status: 0, json: {}, error: lineFor(0, null, fallback, opts), slow };
  const { ok, status, json } = read;
  return ok ? { ok, status, json } : { ok, status, json, error: lineFor(status, json, fallback, opts), slow: false };
}

// The same for a route that answers with a file: its bytes and the headers it
// came with, or the line.
export async function postForFile(
  url: string,
  body: unknown,
  { fallback, timeoutMs, ...opts }: PostOptions,
): Promise<{ ok: true; file: Blob; headers: Headers } | { ok: false; error: string }> {
  const { read } = await answerOf(url, body, timeoutMs, async (res) =>
    res.ok
      ? { ok: true as const, file: await res.blob(), headers: res.headers }
      : { ok: false as const, error: await errorMessage(res, fallback, opts) },
  );
  return read ?? { ok: false, error: lineFor(0, null, fallback, opts) };
}

// ── The inquiry and the questionnaire ──

// How long the two public forms wait. Longer than their routes may run
// (maxDuration, 60 seconds), so a send that will still answer is never given
// up on.
export const FORM_TIMEOUT_MS = 75_000;

// With no answer the form can't tell whether it was sent, so it says so. The
// send id posted with the answers (src/components/forms/kept.ts) is what makes
// sending again safe.
const FORM_NO_ANSWER =
  "I couldn't tell whether that went through. Check your connection and send it again. It won't reach me twice. Your answers are still here.";
const FORM_SLOW =
  "This is taking longer than usual, and your message may already be with me. If you don't get a confirmation email in a few minutes, send it again. Your answers are still here.";

// Sends one of the two public forms.
export async function postForm(url: string, body: unknown): Promise<Posted> {
  const sent = await postJson(url, body, {
    fallback: "Something went wrong. Please try again.",
    timeoutMs: FORM_TIMEOUT_MS,
    visitorWords: true,
  });
  return sent.ok || sent.status ? sent : { ...sent, error: sent.slow ? FORM_SLOW : FORM_NO_ANSWER };
}
