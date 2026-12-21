// Whether a store error says something that came after its table is
// missing, as when a deploy lands before its SQL has run. A column: a read
// names it to Postgres (SQLSTATE 42703), and a write is refused by the API
// layer first (PGRST204). A function called through `.rpc`: the API layer
// can't find it in its schema cache (PGRST202), or Postgres says it doesn't
// exist (42883) when that cache is stale. A table: the API layer can't find
// it in its schema cache (PGRST205), or Postgres says it doesn't exist
// (42P01). The pattern names the column, the function or the table itself,
// so an unrelated error is never mistaken for it. Pure.

type StoreError = { code?: string; message?: string } | null | undefined;

export function missingColumn(error: StoreError, column: RegExp): boolean {
  return (error?.code === "42703" || error?.code === "PGRST204") && column.test(error?.message ?? "");
}

export function missingFunction(error: StoreError, fn: RegExp): boolean {
  return (error?.code === "PGRST202" || error?.code === "42883") && fn.test(error?.message ?? "");
}

export function missingTable(error: StoreError, table: RegExp): boolean {
  return (error?.code === "PGRST205" || error?.code === "42P01") && table.test(error?.message ?? "");
}
