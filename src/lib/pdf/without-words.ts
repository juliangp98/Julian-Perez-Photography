// An error as it may be reported when its own words could quote a client's
// answer or name their file: `said` with the error's kind, and where it
// happened.

export function withoutWords(err: unknown, said: string): Error {
  const safe = new Error(`${said} (${err instanceof Error ? err.name : typeof err})`);
  const where = err instanceof Error ? err.stack?.split("\n").filter((line) => /^\s+at .*(?::\d+:\d+|<anonymous>)\)?$/.test(line)) : undefined;
  if (where?.length) safe.stack = [`${safe.name}: ${safe.message}`, ...where].join("\n");
  return safe;
}
