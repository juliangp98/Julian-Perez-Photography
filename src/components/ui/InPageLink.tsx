"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { opensBeside } from "./opens-beside";

// A link to a place further down the page it's on, by its id ("#packages").
// Next's own, since the router passes over a step in the history it didn't make
// itself: on the way back, the address would change and the page wouldn't. It
// scrolls there and leaves the focus where it was, so that's moved here. The
// place needs a tabIndex.
export default function InPageLink({
  href,
  className,
  children,
}: {
  href: `#${string}`;
  className: string;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      className={className}
      onClick={(e) => {
        if (!opensBeside(e)) document.getElementById(href.slice(1))?.focus({ preventScroll: true });
      }}
    >
      {children}
    </Link>
  );
}
