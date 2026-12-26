// How a script moves the page: smoothly, or straight there for a visitor who
// asks for less motion. globals.css ends every animation for them, and can't
// stop a script that asks for a smooth scroll.
export const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
