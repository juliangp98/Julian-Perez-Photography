// The header's line on a project whose date someone else has (dateCheck in
// src/lib/date-check.ts), on every tab: who is booked on it or holding it,
// each name a link to that project, and, when this project's own portal still
// says the date is held for them, until when. Nothing on any other date.

import { Fragment } from "react";
import Link from "next/link";
import { clashWords, type DateCheck, type DateClash } from "@/lib/date-check";
import { formatHumanDate } from "@/lib/field-format";

// The projects on a date as clashList says them, with each name linked, here
// and in Compose's warning.
export function ClashLinks({ on }: { on: readonly DateClash[] }) {
  return on.map((clash, i) => {
    const { before, name, after } = clashWords(clash);
    return (
      <Fragment key={clash.id}>
        {i > 0 && "; "}
        {before}
        <Link href={`/admin/projects/${clash.id}`} className="underline underline-offset-4 hover:text-accent">
          {name}
        </Link>
        {after}
      </Fragment>
    );
  });
}

export default function ThisDate({
  check,
  heldUntil,
}: {
  check: DateCheck;
  // The last day of this project's own hold, while its portal shows it.
  heldUntil?: string;
}) {
  if (check.state !== "taken") return null;
  return (
    <p className="mt-2 text-[0.9375rem] text-danger">
      This date: <ClashLinks on={check.on} />.
      {heldUntil && ` Their portal says it's held until ${formatHumanDate(heldUntil)}.`}
    </p>
  );
}
