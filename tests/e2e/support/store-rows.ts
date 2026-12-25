// An in-memory table answering what the site asks of its store (Supabase's
// REST API), for a script that runs the site's own code: which rows a read's
// filters find, and how they're answered.

export type Row = Record<string, unknown>;

// Whether a read's filters find a row: the parts of them the scripts use.
export function matches(row: Row, params: URLSearchParams): boolean {
  for (const [column, filter] of params) {
    const value = row[column] ?? null;
    if (filter.startsWith("eq.") && String(value) !== filter.slice(3)) return false;
    if (filter === "is.null" && value !== null) return false;
    // A fill's guard: a project with no answers.
    if (column === "or" && filter.includes("questionnaire_snapshot") && row.questionnaire_snapshot) return false;
    if (filter.startsWith("in.(") && !filter.slice(4, -1).split(",").includes(String(value))) return false;
  }
  return true;
}

// A row under the names its `select` gives the columns.
export function chosen(row: Row, select: string | null): Row {
  if (!select) return row;
  return Object.fromEntries(
    select.split(",").map((part) => {
      const [name, column = name] = part.trim().split(":");
      return [name, row[column] ?? null];
    }),
  );
}

// An answer as the store words one.
export const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...(Array.isArray(body) ? { "content-range": `0-${body.length}/${body.length}` } : {}),
    },
  });
