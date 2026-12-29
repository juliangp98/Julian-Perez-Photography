// The booking's own contract and payments, at the top of its page in the
// portal (`#payments`): the one thing to do about them, if anything; the
// package, the total, the credit and how they'll pay; and beside those the
// contract and each payment by its name, with its amount, its day and whether
// it's paid, linked when it has an invoice to open. Drawn only for a reader who
// owns every session of the booking, from words worked out on the server
// (Paperwork in src/lib/portal-view.ts), which hold no balance, no name for how
// the booking is paid and no note of Julian's. The owner's "View as client"
// (`preview`) draws the same. Server-rendered.

import { partTitle } from "@/components/area/AreaPage";
import { FileRow, FileRows } from "@/components/portal/ProjectFiles";
import { NextStepCard, WriteLink } from "@/components/portal/ProjectTop";
import { Fact, Facts } from "@/components/ui/Facts";
import Panel from "@/components/ui/Panel";
import type { Paperwork } from "@/lib/portal-view";

// Its heading, which the page's list to jump to reads too.
export const PAPERWORK_TITLE = "Contract and payments";

export default function BookingPaperwork({
  paperwork,
  writes,
  preview,
}: {
  paperwork: Paperwork;
  // The page has a box to write to Julian.
  writes: boolean;
  preview: boolean;
}) {
  const { next, asks, packageName, total, credit, payingBy, contractHref, contractState, payments, perSession, paymentLine } =
    paperwork;
  const terms = !!(packageName || total || credit || payingBy);
  const rows = !!contractHref || payments.length > 0;
  return (
    <section id="payments" tabIndex={-1} aria-labelledby="payments-heading" className="lands mt-8 outline-none sm:mt-10">
      <h2 id="payments-heading" className={partTitle}>
        {PAPERWORK_TITLE}
      </h2>
      {next && (
        <div className="mt-3">
          <NextStepCard step={next} preview={preview} leads={asks} level={3} name="contract and payments" />
          {asks && writes && <WriteLink />}
        </div>
      )}
      {(terms || rows || perSession || paymentLine) && (
        <div className={`grid items-start gap-x-18 gap-y-5 *:min-w-0 lg:grid-cols-2 ${next ? "mt-6" : "mt-3"}`}>
          {(terms || paymentLine) && (
            <div>
              {terms && (
                <Panel>
                  <Facts columns>
                    <Fact label="Package">{packageName}</Fact>
                    <Fact label="Total">{total}</Fact>
                    <Fact label="Credit">{credit}</Fact>
                    <Fact label="Paying by">{payingBy}</Fact>
                  </Facts>
                </Panel>
              )}
              {paymentLine && <p className={`text-[0.9375rem] text-muted ${terms ? "mt-3" : ""}`.trim()}>{paymentLine}</p>}
            </div>
          )}
          {(rows || perSession) && (
            <div>
              {rows && (
                <FileRows>
                  {contractHref && <FileRow href={contractHref} label="Your contract" detail={contractState} />}
                  {payments.map((p) => (
                    <FileRow key={p.id} href={p.href} label={p.label} detail={p.state} press={p.press} />
                  ))}
                </FileRows>
              )}
              {perSession && (
                <p className={`text-[0.9375rem] text-muted ${rows ? "mt-3" : ""}`.trim()}>
                  Each session is invoiced on its own, in its section below.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
