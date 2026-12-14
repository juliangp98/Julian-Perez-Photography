// One message on a thread, as a native <details> that opens without scripts.
// The <summary> is the row's closed face: line one is the header (who wrote
// it, for the owner its kind and "Not shown to the client"; on the right the
// time, and for the owner its status), and line two, shown while the row is
// closed, names who it went to, starts the body (the snippet messageBody
// gives, its links read by their words or hosts) and carries a paperclip
// when it has files. The opened part is one block with the rest:
// the subject, the body, To and Cc, the file names, the owner's detail and
// the actions. Nothing in the <summary> is a button or a link. Which rows
// start open, and what each line says, is the thread's to decide
// (MessageThread).
export default function ThreadRow({
  open,
  outgoing,
  dropped,
  who,
  kind,
  notToClient,
  when,
  status,
  recipients,
  snippet,
  hasFiles,
  children,
}: {
  open: boolean;
  // Mail the studio sent, drawn on white; mail in sits on the page's tint.
  outgoing: boolean;
  // A row that wasn't forwarded, drawn faded.
  dropped: boolean;
  who: string;
  // The owner's label for the row's kind.
  kind?: string;
  notToClient?: boolean;
  when: string;
  // The owner's status label, as muted text or a Badge.
  status?: React.ReactNode;
  // The To and Cc line (recipientLabels).
  recipients?: string;
  snippet: string;
  hasFiles: boolean;
  // The opened part's contents.
  children: React.ReactNode;
}) {
  const preview = [recipients, snippet].filter(Boolean).join(" · ");
  return (
    <li
      className={`rounded-lg border border-border ${outgoing ? "bg-white" : "bg-background"} ${dropped ? "opacity-60" : ""}`.trim()}
    >
      <details open={open} className="group/row">
        <summary className="flex cursor-pointer list-none items-start gap-3 rounded-lg p-4 group-open/row:pb-0 [&::-webkit-details-marker]:hidden">
          <span className="block min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs">
              <span>
                <span className="font-medium text-foreground">{who}</span>
                {kind && <span className="text-muted"> · {kind}</span>}
                {notToClient && <span className="text-muted"> · Not shown to the client</span>}
              </span>
              <span className="text-muted">
                {when}
                {status && (
                  <>
                    {" · "}
                    {status}
                  </>
                )}
              </span>
            </span>
            {(preview || hasFiles) && (
              <span className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted group-open/row:hidden">
                <span className="min-w-0 truncate">{preview}</span>
                {hasFiles && (
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="h-3.5 w-3.5 shrink-0"
                    role="img"
                    aria-label="Has attachments"
                  >
                    <path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5" />
                  </svg>
                )}
              </span>
            )}
          </span>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="mt-px h-4 w-4 shrink-0 text-muted transition-transform group-open/row:rotate-180"
            aria-hidden
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </summary>
        <div className="px-4 pb-4">{children}</div>
      </details>
    </li>
  );
}
