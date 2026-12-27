import { useEffect, type RefObject } from "react";

// How much of the page is covered when it's a keyboard that covers it. The
// browser's own bars come and go in less.
const KEYBOARD = 80;

// Keeps the open chat above a phone's keyboard while the visitor is in it. The
// keyboard covers what's fixed to the bottom of the page and changes no height
// that CSS can read, so the part of the page still seen is read from the
// browser: `--seen-end` is where it ends, `--seen-tall` how much there is, and
// `data-above` says to stand by them (ConciergeWidget has the classes). With no
// keyboard the panel stays with the bottom edge, which the browser moves more
// smoothly than a script can as its bars slide away.
//
// It holds for the whole panel and not its box alone: pressing Send can take
// the focus from the box, and a panel that moved then would slip from under the
// finger. With the focus on the page, in a form's own box, the chat stays down
// behind the keyboard, out of that box's way.
export function useAboveKeyboard(panel: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    const el = panel.current;
    const seen = window.visualViewport;
    if (!open || !el || !seen) return;

    function stand(inside: boolean) {
      const covered = document.documentElement.clientHeight - seen!.height > KEYBOARD;
      // Zoomed in by two fingers, the visitor has chosen what to look at.
      const above = inside && covered && Math.abs(seen!.scale - 1) < 0.01;
      el!.toggleAttribute("data-above", above);
      el!.style.setProperty("--seen-end", above ? `${seen!.offsetTop + seen!.height}px` : null);
      el!.style.setProperty("--seen-tall", above ? `${seen!.height}px` : null);
    }
    const again = () => stand(el.contains(document.activeElement));
    const into = () => stand(true);
    const outOf = (e: FocusEvent) => stand(el.contains(e.relatedTarget as Node | null));

    again();
    el.addEventListener("focusin", into);
    el.addEventListener("focusout", outOf);
    seen.addEventListener("resize", again);
    seen.addEventListener("scroll", again);
    return () => {
      el.removeEventListener("focusin", into);
      el.removeEventListener("focusout", outOf);
      seen.removeEventListener("resize", again);
      seen.removeEventListener("scroll", again);
    };
  }, [panel, open]);
}
