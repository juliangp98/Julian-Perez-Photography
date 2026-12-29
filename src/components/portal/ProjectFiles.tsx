// A client's links and files as one white list: a project's payments and files
// (ProjectFiles), and a booking's contract and payments (BookingPaperwork).
// Server-rendered.

import type { ReactNode } from "react";
import PartHeading, { ofSession, scoped, type Placement } from "@/components/portal/PartHeading";
import PortalDocumentUpload from "@/components/portal/PortalDocumentUpload";
import { buttonClass } from "@/components/ui/Button";
import type { ClientRecordSafe } from "@/lib/clients";
import { DOCUMENT_TYPES, documentLine, documentPress, type DocumentPress } from "@/lib/labels";
import { fileHref } from "@/lib/uploads";

export function FileRows({ children }: { children: ReactNode }) {
  return <ul className="divide-y divide-border rounded-lg border border-border bg-white px-5">{children}</ul>;
}

// One row: its name, the line under it, and the word for what pressing it does.
// The whole row is the link, which opens in a new tab. With nothing to open yet
// (a booking's payment before its invoice) it reads the same, with no word.
export function FileRow({
  href,
  label,
  detail,
  press = "Open",
}: {
  href?: string;
  label: string;
  detail?: string;
  press?: DocumentPress;
}) {
  const words = (
    <span className="min-w-0 wrap-anywhere">
      <span className="block">{label}</span>
      {detail && <span className="block text-sm text-muted">{detail}</span>}
    </span>
  );
  const row = "flex min-h-15 items-center justify-between gap-5 enlarged:flex-wrap enlarged:gap-1 py-3";
  if (!href) {
    return (
      <li>
        <div className={row}>{words}</div>
      </li>
    );
  }
  return (
    <li>
      <a href={href} target="_blank" rel="noreferrer" className={`group/file ${row}`}>
        {words}
        <span
          className={
            press === "Pay"
              ? buttonClass("main", "sm")
              : "shrink-0 text-[0.9375rem] text-muted underline decoration-rule underline-offset-4 transition group-hover/file:text-foreground group-hover/file:decoration-accent print:hidden"
          }
        >
          {press}
        </span>
      </a>
    </li>
  );
}

// The project's links and files, by kind in the order the kinds are listed
// (proposal, contract, invoices, timeline, highlights, gallery, ...), with a
// place at the end for the couple to add one of theirs (`shares`), and how to
// pay under them. A stored file opens through the file route, which checks who
// is signed in.
export default function ProjectFiles({
  projectId,
  documents,
  paymentLine,
  shares,
  scope,
  level,
  name,
}: {
  projectId: string;
  documents: NonNullable<ClientRecordSafe["documents"]>;
  paymentLine?: string;
  shares: boolean;
} & Placement) {
  const known = DOCUMENT_TYPES.map((t) => t.value);
  const place = (type = "other") => (known.includes(type) ? known.indexOf(type) : known.length);
  const listed = [...documents].sort((a, b) => place(a.type) - place(b.type));
  if (!listed.length && !paymentLine && !shares) return null;
  const headingId = scoped("files-heading", scope);
  const pays = !!paymentLine || listed.some((d) => d.type === "invoice");
  return (
    <section aria-labelledby={headingId} className={listed.length || paymentLine ? undefined : "print:hidden"}>
      <PartHeading level={level} id={headingId} name={name}>
        {pays ? "Payments and files" : "Files"}
      </PartHeading>
      {(listed.length > 0 || shares) && (
        <div className="mt-3">
          <FileRows>
            {listed.map((doc, i) => (
              <FileRow
                key={doc.id ?? i}
                href={fileHref(projectId, doc.url)}
                label={doc.label}
                detail={documentLine(doc)}
                press={documentPress(doc)}
              />
            ))}
            {shares && (
              <li className="py-4 print:hidden">
                <div role="group" aria-label={`Share a file with me${ofSession(name)}`}>
                  <p>Share a file with me</p>
                  <p className="text-sm text-muted">
                    Share anything useful: a venue floor plan, a timeline, an inspiration PDF. I&rsquo;ll see it
                    attached to this project.
                  </p>
                  <PortalDocumentUpload projectId={projectId} />
                </div>
              </li>
            )}
          </FileRows>
        </div>
      )}
      {paymentLine && <p className="mt-3 text-[0.9375rem] text-muted">{paymentLine}</p>}
    </section>
  );
}
