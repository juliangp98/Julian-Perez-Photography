// The booking panel's posts to /api/admin/booking, shared by the panel
// (BookingPanel) and its "Contract and payments" part (BookingMoney), so an
// action reads the route's answer, and says how it went, one way.

import { postJson } from "@/lib/post-json";

// The line after an action (FormStatus).
export type Report = { state: "ok" | "error"; text: string };

const FAILED = "Couldn't save. Try again.";

// The actions a second press does again: another payment on the list. The
// rest change nothing the second time, or are refused with why.
const ONCE: unknown[] = ["payment-add"];

// One post to the booking route: its answer, or the line to show when it
// was refused or failed. `typed` is false for an action that sends nothing
// anyone typed.
export async function post(
  body: Record<string, unknown>,
  typed = true,
): Promise<{ ok: true; json: Record<string, unknown> } | Report> {
  const sent = await postJson("/api/admin/booking", body, {
    fallback: FAILED,
    typed,
    ...(ONCE.includes(body.action) ? { once: "hub" as const } : {}),
  });
  return sent.ok ? { ok: true, json: sent.json } : { state: "error", text: sent.error };
}
