// A failure as Sentry may have it where a project's words are at hand: what was
// being done, the kind of error, and its status or code. Never its message,
// which can quote what was sent: a provider's answer repeats a prompt, and a
// store's names a row. Pure.
export function plainError(doing: string, err: unknown): Error {
  const { name, code, message } = (err ?? {}) as { name?: unknown; code?: unknown; message?: unknown };
  const status = typeof message === "string" ? message.match(/\bAI provider (\d{3})\b/)?.[1] : undefined;
  const known = typeof code === "string" && /^[\w-]{1,20}$/.test(code) ? code : undefined;
  const what = [typeof name === "string" ? name : undefined, status ?? known].filter(Boolean).join(" ");
  return new Error(what ? `${doing} (${what})` : doing);
}
