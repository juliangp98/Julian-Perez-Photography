// The booking's own contract and payments, at the top of its page in the
// portal (`#payments`): the one thing to do about them, if anything; the
// package, the total, the credit and how they'll pay; the contract; each
// payment by its name, with its amount, its day and whether it's paid,
// linked when it has an invoice to open; and how to pay. Drawn only for a
// reader who owns every session of the booking, from words worked out on the
// server (Paperwork in src/lib/portal-view.ts), which hold no balance, no
// name for how the booking is paid and no note of Julian's. The owner's
// "View as client" (`preview`) draws the same. Server-rendered.

import { LinkRow, LINK_ROWS, NextStepCard } from "@/components/portal/ProjectSections";
import { Detail } from "@/components/ui/RailCard";
import type { Paperwork } from "@/lib/portal-view";

// Its heading, which the page's list to jump to reads too.
export const PAPERWORK_TITLE = "Contract and payments";

const PART = "text-xs uppercase tracking-[0.18em] text-muted";

export default function BookingPaperwork({ paperwork, preview }: { paperwork: Paperwork; preview: boolean }) {
  const { next, packageName, total, credit, payingBy, contractHref, payments, perSession, paymentLine } = paperwork;
  const terms = !!(packageName || total || credit || payingBy);
  return (
    <section id="payments" aria-labelledby="payments-heading" className="scroll-mt-8 space-y-10 border-t border-border pt-10">
      <h2 id="payments-heading" className="font-serif text-3xl">
        {PAPERWORK_TITLE}
      </h2>
      {next && <NextStepCard step={next} preview={preview} level={3} name="contract and payments" />}
      <div className="space-y-5">
        {terms && (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <Detail label="Package" value={packageName} />
            <Detail label="Total" value={total} />
            <Detail label="Credit" value={credit} />
            <Detail label="Paying by" value={payingBy} />
          </div>
        )}
        {contractHref && (
          <div>
            <h3 className={PART}>Contract</h3>
            <ul className={LINK_ROWS}>
              <LinkRow href={contractHref} label="Your contract" />
            </ul>
          </div>
        )}
        {(payments.length > 0 || perSession) && (
          <div>
            <h3 className={PART}>Payments</h3>
            {payments.length > 0 && (
              <ul className={LINK_ROWS}>
                {payments.map((p) => (
                  <LinkRow key={p.id} href={p.href} label={p.label} detail={p.state} />
                ))}
              </ul>
            )}
            {perSession && (
              <p className="mt-2 text-sm text-muted">Each session is invoiced on its own, in its section below.</p>
            )}
          </div>
        )}
        {paymentLine && <p className="text-sm text-muted">{paymentLine}</p>}
      </div>
    </section>
  );
}
