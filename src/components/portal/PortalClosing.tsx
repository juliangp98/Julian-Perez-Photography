import { getSiteSettings } from "@/lib/content";

// The line every page of the portal ends with: how to reach Julian, in place of
// the site's footer. `writes` is a page with a box to write in, so elsewhere the
// line gives his address.
export default async function PortalClosing({ writes = false }: { writes?: boolean }) {
  const { contactEmail } = await getSiteSettings();
  return (
    <div className="border-t border-border print:hidden">
      <p className="mx-auto max-w-7xl px-6 pt-5 pb-7 text-[15px] text-muted lg:px-10">
        {writes ? (
          "Questions? Write here, or reply to any of my emails. Both reach me."
        ) : (
          <>
            Questions? Reply to any of my emails, or write to{" "}
            <a href={`mailto:${contactEmail}`} className="underline underline-offset-4 wrap-anywhere hover:text-foreground">
              {contactEmail}
            </a>
            .
          </>
        )}
      </p>
    </div>
  );
}
