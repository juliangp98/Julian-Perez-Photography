import Link from "next/link";
import { FaInstagram, FaFacebook, FaYoutube } from "react-icons/fa6";
import { footerLists } from "@/components/marketing/nav/menu-data";
import Button from "@/components/ui/Button";
import { studioToday } from "@/lib/field-format";
import type { SiteSettings } from "@/lib/types";

const SOCIAL = [
  { on: "instagram", name: "Instagram", Icon: FaInstagram },
  { on: "facebook", name: "Facebook", Icon: FaFacebook },
  { on: "youtube", name: "YouTube", Icon: FaYoutube },
] as const;

// Who this is and how to write, then two short lists of the site's pages, each
// linked once. Drawn on the server from the settings the layout read, so what's
// changed in Studio shows here and none of the settings is sent to the browser.
// The layout leaves it out of the portal, the hub and Studio (SiteOnly).
// `journal` is whether the journal has a post that's out.
export default function Footer({ settings, journal }: { settings: SiteSettings; journal: boolean }) {
  // The studio's year: the server's own turns over hours before it.
  const year = studioToday().slice(0, 4);
  // The page above ends with space of its own (pageEnds in page-spacing.ts).
  return (
    <footer className="border-t border-border text-[0.9375rem] text-muted sm:mt-4">
      <div className="max-w-7xl mx-auto px-6 enlarged:px-3 lg:px-10 py-10 sm:py-14 grid grid-cols-2 gap-8 md:grid-cols-4">
        <div className="col-span-full min-w-0 md:col-span-2">
          <div className="font-serif text-[1.375rem] text-foreground">{settings.siteName}</div>
          <p className="mt-2">{settings.coverageArea}</p>
          <p className="mt-1">
            <a
              href={`mailto:${settings.contactEmail}`}
              className="inline-flex min-h-11 items-center text-foreground underline underline-offset-4 wrap-anywhere"
            >
              {settings.contactEmail}
            </a>
          </p>
          <div className="mt-2 flex flex-wrap gap-3">
            {SOCIAL.map(({ on, name, Icon }) => {
              const href = settings.social[on];
              return (
                href && (
                  <Button key={on} href={href} external variant="choice" size="icon" aria-label={name}>
                    <Icon size={16} />
                  </Button>
                )
              );
            })}
          </div>
        </div>
        {footerLists(journal).map(({ title, places }) => (
          <nav key={title} aria-label={title} className="min-w-0">
            <div className="mb-1.5 font-medium text-foreground">{title}</div>
            <ul>
              {places.map(({ href, label }) => (
                <li key={href}>
                  <Link
                    href={href}
                    className="flex min-h-11 items-center transition hover:text-foreground sm:min-h-8.5"
                  >
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-border">
        <div className="max-w-7xl mx-auto px-6 enlarged:px-3 lg:px-10 py-6 text-sm flex flex-col md:flex-row gap-3 justify-between">
          <div>
            © {year} {settings.siteName}. All rights reserved.
          </div>
          <div>{settings.bookingStatus}</div>
        </div>
      </div>
    </footer>
  );
}
