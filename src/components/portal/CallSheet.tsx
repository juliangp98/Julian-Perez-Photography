// What a second photographer needs on the day, in one place. Server-rendered.

import PartHeading, { scoped, type Placement } from "@/components/portal/PartHeading";
import { Places } from "@/components/portal/ProjectDay";
import { Fact, Facts } from "@/components/ui/Facts";
import Panel from "@/components/ui/Panel";
import type { ClientRecordSafe } from "@/lib/clients";
import { formatEventDate, formatOtherDates, guestCountLabel, type PhoneLink } from "@/lib/field-format";
import { fileHref } from "@/lib/uploads";

const link = "underline decoration-rule underline-offset-4 hover:text-accent-text hover:decoration-accent";

// Who they reach on the day: Julian's number to call, large enough to press in
// a hurry, with his email under it, or, with no number, the email alone.
function DayOfContact({ email, phone }: { email: string; phone?: PhoneLink }) {
  const write = (
    <>
      Julian,{" "}
      <a href={`mailto:${email}`} className={`${link} wrap-anywhere`}>
        {email}
      </a>
    </>
  );
  if (!phone) return write;
  return (
    <>
      <a href={phone.href} className={`${link} inline-flex min-h-12 items-center text-[26px] font-medium whitespace-nowrap`}>
        {phone.text}
      </a>
      <span className="block">{write}</span>
    </>
  );
}

export default function CallSheet({
  record,
  dayOfContact,
  dayOfPhone,
  scope,
  level,
  name,
}: { record: ClientRecordSafe; dayOfContact: string; dayOfPhone?: PhoneLink } & Placement) {
  const people = [record.clientName, record.partnerName].filter(Boolean).join(" and ");
  // Julian's timeline for the day (a client's draft stays under their files).
  const timelines = (record.documents ?? []).filter((d) => d.type === "timeline" && d.uploadedBy !== "client");
  const headingId = scoped("call-sheet-heading", scope);
  return (
    <section aria-labelledby={headingId}>
      <PartHeading level={level} id={headingId} name={name}>
        Call sheet
      </PartHeading>
      <Panel size="roomy" className="mt-3 grid gap-x-18 gap-y-3.5 lg:grid-cols-2">
        <Facts>
          <Fact label="When">{formatEventDate(record.eventDate, { weekday: true }) || "Date to be set"}</Fact>
          <Fact label="Day-of contact">
            <DayOfContact email={dayOfContact} phone={dayOfPhone} />
          </Fact>
          <Fact label="Who">{[people, guestCountLabel(record.guestCount)].filter(Boolean).join(", ")}</Fact>
        </Facts>
        <Facts>
          {!!record.locations?.length && (
            <Fact label="Where">
              <Places places={record.locations} />
            </Fact>
          )}
          <Fact label="Timeline">
            {timelines.length ? (
              <ul>
                {timelines.map((t, i) => (
                  <li key={t.id ?? i}>
                    <a href={fileHref(record.id, t.url)} target="_blank" rel="noreferrer" className={`${link} inline-flex min-h-11 items-center wrap-anywhere`}>
                      {t.label}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <span className="text-muted">Not shared yet.</span>
            )}
          </Fact>
          <Fact label="Other dates" lines>
            {formatOtherDates(record.secondaryDates)}
          </Fact>
        </Facts>
      </Panel>
    </section>
  );
}
