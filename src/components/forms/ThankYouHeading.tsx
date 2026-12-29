"use client";

import { useEffect, useRef } from "react";

// The heading of a form's thank-you, which takes the form's place on the page.
// The form was longer, so the page is left scrolled past it: the heading takes
// focus, which also reads it out, and comes into view under the sticky header.
export default function ThankYouHeading() {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "start" });
  }, []);

  return (
    <h2 ref={ref} tabIndex={-1} className="lands font-serif title-30 leading-[1.2] focus:outline-none">
      Thank you.
    </h2>
  );
}
