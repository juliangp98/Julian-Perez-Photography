import Link from "next/link";
import { FaInstagram, FaFacebook, FaYoutube } from "react-icons/fa6";
import Button from "@/components/ui/Button";
import { studioToday } from "@/lib/field-format";
import type { SiteSettings } from "@/lib/types";

// Drawn on the server from the settings the layout read, so what's changed in
// Studio shows here and none of the settings is sent to the browser. The layout
// leaves it out on /studio (HideOnStudio).
export default function Footer({ settings }: { settings: SiteSettings }) {
  // The studio's year: the server's own turns over hours before it.
  const year = studioToday().slice(0, 4);
  return (
    <footer className="border-t border-border mt-24">
      <div className="max-w-7xl mx-auto px-6 lg:px-10 py-14 grid gap-10 md:grid-cols-4">
        <div className="md:col-span-2">
          <div className="font-serif text-2xl">{settings.siteName}</div>
          <p className="mt-3 text-sm text-muted max-w-sm">
            {settings.tagline}
          </p>
          <p className="mt-3 text-sm text-muted">
            {settings.coverageArea}
          </p>
          <p className="mt-3 text-sm">
            <a
              href={`mailto:${settings.contactEmail}`}
              className="underline underline-offset-4"
            >
              {settings.contactEmail}
            </a>
          </p>
          <div className="mt-5 flex gap-3">
            {settings.social.instagram && (
              <Button
                href={settings.social.instagram}
                external
                variant="choice"
                size="icon"
                aria-label="Instagram"
              >
                <FaInstagram size={16} />
              </Button>
            )}
            {settings.social.facebook && (
              <Button
                href={settings.social.facebook}
                external
                variant="choice"
                size="icon"
                aria-label="Facebook"
              >
                <FaFacebook size={16} />
              </Button>
            )}
            {settings.social.youtube && (
              <Button
                href={settings.social.youtube}
                external
                variant="choice"
                size="icon"
                aria-label="YouTube"
              >
                <FaYoutube size={16} />
              </Button>
            )}
          </div>
        </div>
        <div className="text-sm">
          <div className="font-medium mb-3">Explore</div>
          <ul className="space-y-2 text-muted">
            <li>
              <Link href="/portfolio" className="hover:text-foreground">
                Portfolio
              </Link>
            </li>
            <li>
              <Link href="/services" className="hover:text-foreground">
                Services &amp; Pricing
              </Link>
            </li>
            <li>
              <Link href="/about" className="hover:text-foreground">
                About
              </Link>
            </li>
            <li>
              <Link href="/journal" className="hover:text-foreground">
                Journal
              </Link>
            </li>
            <li>
              <Link href="/faq" className="hover:text-foreground">
                FAQ
              </Link>
            </li>
            <li>
              <Link href="/inquire" className="hover:text-foreground">
                Inquire
              </Link>
            </li>
            <li>
              <Link href="/book" className="hover:text-foreground">
                Book
              </Link>
            </li>
          </ul>
        </div>
        <div className="text-sm">
          <div className="font-medium mb-3">For clients</div>
          <ul className="space-y-2 text-muted">
            <li>
              <Link href="/portal" className="hover:text-foreground">
                Project portal
              </Link>
            </li>
            <li>
              <Link href="/client" className="hover:text-foreground">
                Client galleries
              </Link>
            </li>
            <li>
              <Link
                href="/questionnaire"
                className="hover:text-foreground"
              >
                Plan your session
              </Link>
            </li>
            <li>
              <a
                href={settings.clientGalleryUrl}
                target="_blank"
                rel="noreferrer"
                className="hover:text-foreground"
              >
                Pic-Time portal ↗
              </a>
            </li>
          </ul>
        </div>
      </div>
      <div className="border-t border-border">
        <div className="max-w-7xl mx-auto px-6 lg:px-10 py-6 text-sm text-muted flex flex-col md:flex-row gap-3 justify-between">
          <div>
            © {year} {settings.siteName}. All rights reserved.
          </div>
          <div>{settings.bookingStatus}</div>
        </div>
      </div>
    </footer>
  );
}
