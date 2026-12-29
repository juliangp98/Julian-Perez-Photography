"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { opensBeside } from "./opens-beside";

// A link to a place further down the page it's on, by its id ("#packages").
// Next's own, since the router passes over a step in the history it didn't make
// itself: on the way back, the address would change and the page wouldn't. It
// scrolls there and leaves the focus where it was, so that's moved here. Pressed
// again with the address already there, it wouldn't move, so that's done here
// too. The place needs a tabIndex.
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
        const place = document.getElementById(href.slice(1));
        if (opensBeside(e) || !place) return;
        place.focus({ preventScroll: true });
        if (window.location.hash !== href) return;
        e.preventDefault();
        place.scrollIntoView();
      }}
    >
      {children}
    </Link>
  );
}
