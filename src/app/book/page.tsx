import type { Metadata } from "next";
import Link from "next/link";
import { getSiteSettings } from "@/lib/content";
import CalloutCard from "@/components/ui/CalloutCard";
import Button from "@/components/ui/Button";
import SubNav, { FUNNEL_TABS } from "@/components/ui/SubNav";
import { pageMetadata } from "@/lib/page-metadata";
import { REPLY_WITHIN } from "@/lib/site-settings-data";

export function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    path: "/book",
    title: "Book a Call",
    description: "Pick a time for a discovery, planning or timeline call with me, or send your date to book a session.",
  });
}

export default async function BookPage() {
  const settings = await getSiteSettings();
  return (
    <section className="max-w-7xl mx-auto px-6 lg:px-10 py-20">
      <SubNav items={FUNNEL_TABS} />
      <h1 className="mt-6 font-serif text-5xl">Book a call</h1>
      <p className="mt-4 text-muted max-w-2xl">
        Pick a call and a time below. My Square calendar is live, so what you
        see is open.
      </p>

      {/* The calendar takes calls only: a session starts with a date sent
          through /inquire. Two boxes above the embed, stacked on mobile, say
          which is which before the calendar. */}
      <div className="mt-10 grid gap-5 lg:grid-cols-2">
        <div className="p-6 border border-accent rounded-lg bg-white">
          <h2 className="text-xs uppercase tracking-[0.2em] text-accent">
            Booking a session?
          </h2>
          <p className="mt-2 text-foreground">
            <Link href="/inquire" className="underline underline-offset-4 hover:text-accent">
              Send me your date
            </Link>{" "}
            and what you&rsquo;re planning. I&rsquo;ll reply {REPLY_WITHIN}{" "}
            with what&rsquo;s open and a price.
          </p>
          <p className="mt-3 text-sm text-muted">
            A signed contract and a retainer hold your date.{" "}
            {settings.paymentPreferences}
          </p>
        </div>
        <div className="p-6 border border-border rounded-lg bg-white">
          <h2 className="text-xs uppercase tracking-[0.2em] text-muted">
            Which call?
          </h2>
          <ul className="mt-2 space-y-2 text-sm text-foreground">
            <li>
              <strong>Discovery:</strong>{" "}
              you&rsquo;re thinking about booking. No commitment.
            </li>
            <li>
              <strong>Planning:</strong>{" "}
              you&rsquo;re booked, and we go over your session.
            </li>
            <li>
              <strong>Wedding timeline:</strong> we plan your day hour by hour.
            </li>
            <li>
              <strong>Venue walkthrough:</strong> we see the place together
              before the day.
            </li>
          </ul>
        </div>
      </div>

      {/* Embedded Square Appointments calendar. Square doesn't set
          X-Frame-Options or a CSP frame-ancestors directive on the
          public booking page, so framing is allowed. We give it a tall
          min-height because the Square layout is scroll-heavy and a
          short iframe forces double scrollbars.

          We previously tried a sandbox attribute to keep service-detail
          clicks inside the embed, but Square's app silently no-ops
          inside a sandboxed frame (it detects the restricted context
          and refuses to navigate at all). The "Open in new tab" button
          below + the note about it are the supported fallback for
          users who'd rather complete booking on squareup.com directly. */}
      <div className="mt-12 rounded-lg overflow-hidden border border-border bg-white">
        <iframe
          src={settings.bookingUrl}
          title="Square Appointments: book a call"
          className="w-full h-[85vh] min-h-[800px]"
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
        />
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
        <p className="text-xs text-muted">
          Embed not loading? Use the &ldquo;Open in new tab&rdquo; button.
          Some browsers block cross-site iframes by default.
        </p>
        <Button href={settings.bookingUrl} external>
          Open in new tab →
        </Button>
      </div>

      <div className="mt-10 max-w-3xl">
        <CalloutCard
          eyebrow="Booked or seriously considering?"
          title="Plan your session"
          description="Start your service-specific planning questionnaire so I can show up with everything I need on the day. It autosaves in your browser, so you can fill it out in pieces."
          actions={[{ label: "Plan your session →", href: "/questionnaire" }]}
        >
          <div className="mt-8 pt-8 border-t border-border">
            <div className="text-xs uppercase tracking-[0.2em] text-muted">
              Or, prefer to write?
            </div>
            <p className="mt-2 text-sm text-muted leading-relaxed">
              No need to pick a time today. Send a note and I&rsquo;ll help you
              figure out the right fit, or email me directly.
            </p>
            <div className="mt-4 flex flex-wrap gap-3">
              <Button href={`mailto:${settings.contactEmail}`} external>
                Email me directly
              </Button>
              <Button href="/inquire" variant="secondary">
                Inquire
              </Button>
            </div>
          </div>
        </CalloutCard>
      </div>
    </section>
  );
}
