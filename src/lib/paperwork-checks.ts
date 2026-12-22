// The paperwork on the Overview checklist (src/components/admin/
// ProjectOverview.tsx): the contract and the retainer toward the shoot, and
// the invoices after it. A one-off's are its own.
//
// On a booking's session (`booking`, bookingStepContext in ./bookings) that
// shares the booking's own contract and retainer (bookingPaper there), those
// two are the booking's. Otherwise a session at Contract signed or later
// without a contract of its own reads the booking's while the booking covers
// it ("Covered by <booking>"), the money too while it has no invoice of its
// own, and a session with its own contract reads as a one-off does. After the
// shoot, a booking that asks for payments of its own, or an invoice per
// session, counts them on the session its review waits on alone. Pure, so the
// specs read it as the page does.

import { nextPayment } from "./booking-money";
import type { BookingStepContext } from "./bookings";
import { statusRank } from "./client-status";
import { invoiceState } from "./labels";
import { openInvoice } from "./project-links";

export type ChecklistItem = { label: string; done: boolean; detail?: string };

type CheckedProject = {
  documents?: { type?: string; uploadedBy?: string; dueAt?: string; paidAt?: string }[];
};

// `status` is the stage the project is at, or stopped at when it's closed
// (lastOpenStatus), and `today` the studio's day.
export function paperworkChecks(
  project: CheckedProject,
  { status, today, booking }: { status?: string; today: string; booking?: BookingStepContext },
): { contract: ChecklistItem; retainer: ChecklistItem; invoices: ChecklistItem } {
  const julians = (project.documents ?? []).filter((d) => d.uploadedBy !== "client");
  const ownContract = julians.some((d) => d.type === "contract");
  const own = julians.filter((d) => d.type === "invoice");
  const open = openInvoice(project, today);
  const paper = booking?.paper;
  const covered =
    booking?.covered && statusRank(status) >= statusRank("contract-signed") && !ownContract
      ? `Covered by ${booking.label}`
      : undefined;
  const moneyCovered = own.length ? undefined : covered;

  const contract = (): Omit<ChecklistItem, "label"> => {
    if (paper) return paper.contract ? { done: true, detail: `On ${booking?.label}` } : { done: false };
    return covered ? { done: true, detail: covered } : { done: ownContract };
  };

  const retainer = (): Omit<ChecklistItem, "label"> => {
    if (paper) {
      return paper.retainer
        ? { done: !!paper.retainer.paidAt, detail: `${invoiceState(paper.retainer)}, on ${booking?.label}` }
        : { done: false, detail: "No retainer yet" };
    }
    if (moneyCovered) return { done: true, detail: moneyCovered };
    return { done: own.some((d) => d.paidAt), detail: own.length ? undefined : "No invoice yet" };
  };

  const invoices = (): Omit<ChecklistItem, "label"> => {
    const payments = booking?.money?.payments ?? [];
    const perSession = booking?.money?.plan === "per-session";
    if (booking && (payments.length || perSession)) {
      // The first one unpaid, this session's own before the booking's.
      const owed = booking.review.waitsHere && !open ? nextPayment(payments) : undefined;
      if (owed) return { done: false, detail: `${owed.label} on ${booking.label}. ${invoiceState(owed)}` };
      if (!own.length) {
        return perSession && !booking.includedIn
          ? { done: false, detail: "No invoice yet" }
          : { done: true, detail: `Covered by ${booking.label}` };
      }
    } else if (moneyCovered) {
      return { done: true, detail: moneyCovered };
    }
    return { done: own.length > 0 && !open, detail: open ? invoiceState(open) : own.length ? "Paid" : "No invoice yet" };
  };

  return {
    contract: { label: "Contract added", ...contract() },
    retainer: { label: "Retainer paid", ...retainer() },
    invoices: { label: "Invoices paid", ...invoices() },
  };
}
