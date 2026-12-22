// The booking panel's posts to /api/admin/booking, shared by the panel
// (BookingPanel) and its "Contract and payments" part (BookingMoney), so an
// action reads the route's answer, and says how it went, one way.

// The line after an action (FormStatus).
export type Report = { state: "ok" | "error"; text: string };

const FAILED = "Couldn't save. Try again.";

// One post to the booking route: its answer, or the line to show when it
// was refused or failed.
export async function post(
  body: Record<string, unknown>,
): Promise<{ ok: true; json: Record<string, unknown> } | Report> {
  try {
    const res = await fetch("/api/admin/booking", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.ok) return { ok: true, json };
    // The route's own words: a refusal, the missing bookings SQL (503) or its
    // failure line.
    return { state: "error", text: typeof json.error === "string" ? json.error : FAILED };
  } catch {
    return { state: "error", text: FAILED };
  }
}
