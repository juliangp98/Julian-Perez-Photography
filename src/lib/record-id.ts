// What a project id looks like: a UUID, in either case. Anything else (a
// mistyped or truncated URL) can't match a row, and handing it to Postgres
// fails the uuid cast rather than finding nothing, so the store's helpers
// treat it as a missing row up front, the forms ignore it, and the sign-in
// return paths refuse it. Pure, with no imports, so the browser's forms share
// the store's rule.

// The pattern alone, for building into a longer one (a path).
export const RECORD_ID_PATTERN = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";

const RECORD_ID = new RegExp(`^${RECORD_ID_PATTERN}$`);

export function isRecordId(id: string): boolean {
  return RECORD_ID.test(id);
}
