import Link from "next/link";
import type { ReactNode } from "react";

// Tiny inline-markdown renderer. Supports [label](href) only.
// Internal hrefs (starting with "/") render as <Link>; everything else as
// a new-tab <a>. Plain text segments are returned as strings so React can
// inline them inside paragraphs without extra wrappers.
//
// `services` is every service on the site. A link to the page of one that isn't
// among them, hidden in Studio or gone, would lead to a missing page, so its
// words stand there alone.
const LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g;
const SERVICE_PAGE = /^\/services\/([^/?#]+)/;

export function renderInline(text: string, services: readonly { slug: string }[]): ReactNode[] {
  const out: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  LINK_RE.lastIndex = 0;
  while ((match = LINK_RE.exec(text)) !== null) {
    const [full, label, href] = match;
    if (match.index > lastIndex) {
      out.push(text.slice(lastIndex, match.index));
    }
    const service = SERVICE_PAGE.exec(href)?.[1];
    if (service && !services.some(({ slug }) => slug === service)) {
      out.push(label);
    } else if (href.startsWith("/")) {
      out.push(
        <Link
          key={`l${key++}`}
          href={href}
          className="underline underline-offset-4 decoration-accent hover:text-accent transition"
        >
          {label}
        </Link>,
      );
    } else {
      out.push(
        <a
          key={`l${key++}`}
          href={href}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-4 decoration-accent hover:text-accent transition"
        >
          {label}
        </a>,
      );
    }
    lastIndex = match.index + full.length;
  }
  if (lastIndex < text.length) {
    out.push(text.slice(lastIndex));
  }
  return out;
}
