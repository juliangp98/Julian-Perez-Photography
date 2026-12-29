// How to reach Julian, at the end of a portal page in place of the site's footer:
// the box and email on a page with a box to write in (`writes`), and elsewhere
// email alone, with his address. No server code, since the page for one that broke
// draws it too.
export default function ClosingLine({ email, writes = false }: { email: string; writes?: boolean }) {
  return (
    <div className="border-t border-border print:hidden">
      <p className="mx-auto max-w-7xl px-6 enlarged:px-3 pt-5 pb-7 text-[0.9375rem] text-muted lg:px-10">
        {writes ? (
          "Questions? Write here, or reply to any of my emails. Both reach me."
        ) : (
          <>
            Questions? Reply to any of my emails, or write to{" "}
            <a href={`mailto:${email}`} className="underline underline-offset-4 wrap-anywhere hover:text-foreground">
              {email}
            </a>
            .
          </>
        )}
      </p>
    </div>
  );
}
