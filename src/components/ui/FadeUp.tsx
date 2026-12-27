"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

// Between two that arrive together.
const STAGGER_MS = 90;

// A list whose parts fade up as they're scrolled to: the parts of Home, the
// groups on Portfolio, a gallery's photos. Its first row never does, nor
// anything on the first screen, which would only show later than it could. A
// part is hidden by this script alone, and only while it's still below the
// window, so without scripts everything is there, and a late one takes nothing
// away that was seen. How it looks, and when nothing hides at all (less motion,
// print), is in globals.css.
//
// The marks go on the parts themselves, beside what React knows of them, so a
// list that's drawn again keeps them.
export default function FadeUp({
  className,
  style,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const arrivals = new IntersectionObserver((entries) => {
      const arrived = entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target as HTMLElement);
      arrived.forEach((part, i) => {
        part.style.setProperty("--fade-up-delay", `${i * STAGGER_MS}ms`);
        part.dataset.fadeUp = "arrived";
        arrivals.unobserve(part);
      });
    });
    // A frame on, when the page stands where it opens.
    const frame = requestAnimationFrame(() => {
      const parts = [...list.current!.children] as HTMLElement[];
      const tops = parts.map((part) => part.getBoundingClientRect().top);
      parts.forEach((part, i) => {
        if (tops[i] < window.innerHeight || tops[i] <= tops[0]) return;
        part.dataset.fadeUp = "below";
        arrivals.observe(part);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      arrivals.disconnect();
    };
  }, []);

  return (
    <div ref={list} className={className} style={style}>
      {children}
    </div>
  );
}
