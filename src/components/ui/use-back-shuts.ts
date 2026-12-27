import { useEffect } from "react";

// Makes the browser's Back shut what is open over a page (a photo, a film)
// instead of leaving the page. What opens stands on a history entry of its own,
// at the page's own address. Back steps off that entry and shuts it. Shut any
// other way, the site steps off the entry itself, so the next Back leaves the
// page as it would have. Next's router takes the two entries for the same page,
// and fetches and scrolls nothing.
//
// One for the whole tab, since a page can hold two viewers, and two that each
// stepped back once would leave it.

type Shut = (swiped: boolean) => void;

// Kept in the entry's state, beside Next's own keys. A reload keeps it, and a
// link followed from the page doesn't.
const MARK = "overPage";

const onEntry = () => Boolean(window.history.state?.[MARK]);

// What Back shuts.
let onBack: Shut | null = null;

// The site's own step back, from the call until the browser has taken it, and
// what waits for that. One that never comes (an entry with nothing before it)
// is given up on.
let stepping: ReturnType<typeof setTimeout> | undefined;
let then: (() => void) | undefined;
const GIVE_UP_MS = 1_000;

// Called in the press that opens it. An entry added any later has no press
// behind it, and a browser passes over those on the way back.
export function hold(shut: Shut) {
  onBack = shut;
  // What waited to follow the last one's close would act under this one.
  then = undefined;
  if (!stepping && !onEntry()) window.history.pushState({ [MARK]: true }, "");
}

// Called as it's shut, Back included. `after` runs once the page is on its own
// entry again.
export function letGo(after?: () => void) {
  onBack = null;
  if (!stepping && !onEntry()) return after?.();
  then = after;
  if (stepping) return;
  stepping = setTimeout(stepped, GIVE_UP_MS);
  window.history.back();
}

function stepped() {
  clearTimeout(stepping);
  stepping = undefined;
  then?.();
  then = undefined;
  // Opened again while the step was on its way.
  if (onBack) hold(onBack);
}

function onPopState(event: PopStateEvent) {
  if (stepping) return stepped();
  if (onEntry()) {
    // Forward, back onto the entry of what has since been shut.
    if (!onBack) letGo();
    return;
  }
  const shut = onBack;
  onBack = null;
  shut?.(event.hasUAVisualTransition);
}

let watching = 0;

// For whatever opens over a page. `shut` is what it also gives `hold`, the same
// from one draw to the next, and is told whether the browser has already drawn
// the page behind, as it does under a swipe back.
export function useBackShuts(shut: Shut) {
  useEffect(() => {
    if (++watching === 1) window.addEventListener("popstate", onPopState);
    // Reloaded with something open, the page starts on its entry.
    if (!onBack) letGo();
    return () => {
      // The page has gone, and what was open went with it.
      if (onBack === shut) onBack = null;
      if (--watching === 0) window.removeEventListener("popstate", onPopState);
    };
  }, [shut]);
}

// For what goes away as the visitor steps through the history, and holds no
// entry of its own: the phone's menu, where Back leaves the page. A step within
// the page's own address counts too, which no change of path would tell.
export function useStepShuts(shut: () => void) {
  useEffect(() => {
    window.addEventListener("popstate", shut);
    return () => window.removeEventListener("popstate", shut);
  }, [shut]);
}
