"use client";

// Opens a viewer (PhotoViewer, FilmViewer) over the page. A viewer brings a
// library most visits never use, so none is loaded with the page: it's asked
// for once the page is quiet, or as soon as a tile is pointed at or reached by
// key. A press darkens the screen at once, with Close on it, and the viewer
// opens over that dark when it arrives. If it can't be loaded, the dark says
// so, and the next press asks again (ui/use-on-demand.ts). Back shuts it from
// the press on, whether or not the viewer is there (ui/use-back-shuts.ts).
//
// The dark ground is this one alone, from the press until the viewer has faded
// (150ms, as every dialog's `fade-in`); the library's own is clear
// (globals.css). The library makes the page inert, holds its scroll and gives
// the focus back, but to whatever had it, and Safari gives a pressed button
// none. So where the visitor lands is kept and focused here: the pressed tile,
// or what the viewer has named since, which is also brought into view.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { createPortal, flushSync } from "react-dom";
import * as Sentry from "@sentry/nextjs";
import type { ControllerRef } from "yet-another-react-lightbox";
import ViewerBar from "@/components/marketing/ViewerBar";
import { hold, letGo, useBackShuts } from "@/components/ui/use-back-shuts";
import { useOnDemand, type Load } from "@/components/ui/use-on-demand";
import { whenQuiet } from "@/lib/when-quiet";

// What every viewer is given beside what it shows.
export type ViewerProps = {
  // What a screen reader calls it.
  name: string;
  // The gallery it was opened from, for the bar.
  gallery: string;
  // Whether a press beside what it shows shuts it.
  pressShuts: boolean;
  // Filled with the library's own controls while it's there.
  library: RefObject<ControllerRef | null>;
  // Says where closing lands, in place of the pressed tile, and which edge of
  // the screen it's brought to.
  landOn: (el: HTMLElement, block: ScrollLogicalPosition) => void;
  // Once it has faded in, as it begins to fade out, and once it has.
  onEntered: () => void;
  onLeaving: () => void;
  onShut: () => void;
};

// How long after the press that opens it a press on the ground does nothing: a
// double click's second lands there, and would shut what the first opened.
const DOUBLE_CLICK_MS = 600;

// On a Back, some browsers put the page where it was later than a frame on.
const PUT_BACK_MS = 150;

const DIDNT_OPEN = "That didn't open. Reload the page and try again.";

type Opened<P> = { props: P; press: number; entered: boolean; leaving: boolean };

// `load` is the viewer's import, kept outside the component. `ready` is false
// where nothing on the page would open in it, and it's never asked for.
export function useViewer<P extends object>(
  load: Load<P & ViewerProps>,
  { name, gallery, ready }: Pick<ViewerProps, "name" | "gallery"> & { ready: boolean },
) {
  const { Part: Viewer, bring, ask: askAhead } = useOnDemand(load);
  const [opened, setOpened] = useState<Opened<P> | null>(null);
  const [failed, setFailed] = useState(false);
  const [pressShuts, setPressShuts] = useState(false);
  // Counts the presses and the shuts, so what was asked for by a press that's
  // over changes nothing.
  const presses = useRef(0);
  const ground = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  // Refs, since Back is given `shut` in the press itself, before there's any
  // state for it to read.
  const landing = useRef<{ pressed: HTMLElement; el: HTMLElement; block: ScrollLogicalPosition }>(null);
  const library = useRef<ControllerRef>(null);

  const ask = useCallback(() => {
    if (ready) askAhead();
  }, [ready, askAhead]);

  useEffect(() => {
    if (!ready) return;
    return whenQuiet(ask);
  }, [ready, ask]);

  const landOn = useCallback((el: HTMLElement, block: ScrollLogicalPosition) => {
    landing.current = { ...landing.current!, el, block };
  }, []);

  // The pressed tile is where it was, so for that one the page moves only if
  // none of it is in the window, as after a phone is turned. For another it
  // moves a frame on, since on a Back the browser first puts it where it was
  // itself, and at once, while the dark still covers it. Then once more, unless
  // something has been opened or shut since.
  const bringIntoView = useCallback(() => {
    const { pressed, el, block } = landing.current!;
    const press = presses.current;
    const go = () => {
      if (presses.current !== press) return;
      const { top, bottom } = el.getBoundingClientRect();
      if (el !== pressed || bottom <= 0 || top >= innerHeight) el.scrollIntoView({ block, behavior: "instant" });
    };
    requestAnimationFrame(go);
    setTimeout(go, PUT_BACK_MS);
  }, []);

  // There now, and again once the browser has stepped back, which moves the
  // page itself.
  const land = useCallback(() => {
    const go = () => {
      landing.current!.el.focus({ preventScroll: true });
      bringIntoView();
    };
    go();
    letGo(go);
  }, [bringIntoView]);

  // Gone at once, with no fade: with no viewer there yet, or after a swipe back
  // that has already shown the page. The page takes the focus only once the
  // viewer is out of it.
  const drop = useCallback(() => {
    presses.current++;
    flushSync(() => setOpened(null));
    land();
  }, [land]);

  const shut = useCallback(
    (swiped: boolean) => {
      if (library.current && !swiped) library.current.close();
      else drop();
    },
    [drop],
  );
  useBackShuts(shut);

  const open = (props: P, pressed: HTMLElement) => {
    const press = ++presses.current;
    landing.current = { pressed, el: pressed, block: "nearest" };
    hold(shut);
    setFailed(false);
    setPressShuts(false);
    setOpened({ props, press, entered: false, leaving: false });
    bring().catch((err) => {
      if (presses.current !== press) return;
      Sentry.captureException(err, { level: "warning", tags: { boundary: "viewer" } });
      setFailed(true);
    });
  };

  // The focus is on the dark from the press, so it's never lost to the page
  // behind, and on Close once Close is all there is to do.
  const press = opened?.press;
  const arrived = Viewer !== null;
  useLayoutEffect(() => {
    if (press !== undefined) (failed ? close.current : ground.current)?.focus({ preventScroll: true });
  }, [press, arrived, failed]);

  useEffect(() => {
    if (press === undefined) return;
    const timer = setTimeout(() => setPressShuts(true), DOUBLE_CLICK_MS);
    return () => clearTimeout(timer);
  }, [press]);

  if (!opened) return { ask, open, viewer: null };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") drop();
    // Close is the only stop.
    if (event.key === "Tab") {
      event.preventDefault();
      close.current?.focus();
    }
  };

  const viewer = (
    <>
      {createPortal(
        <div
          ref={ground}
          tabIndex={-1}
          className={`fade-in fixed inset-0 z-60 flex items-center justify-center bg-dark px-6 text-background outline-none ${
            opened.leaving ? "opacity-0" : ""
          }`}
          // The viewer is a dialog of its own, so with it there this is only
          // the dark behind it.
          {...(!arrived && { role: "dialog", "aria-modal": true, "aria-label": name, onKeyDown })}
        >
          {failed && !arrived && (
            <p role="alert" className="text-center">
              {DIDNT_OPEN}
            </p>
          )}
          {/* It stays until the viewer has faded in over it, so the two never
              leave a gap. The viewer hides it from the keyboard and from
              screen readers as it opens. */}
          {!opened.entered && <ViewerBar gallery={gallery} onClose={drop} closeRef={close} />}
        </div>,
        document.body,
      )}
      {Viewer && (
        <Viewer
          {...opened.props}
          // A press while the last one fades opens a new viewer, and the old
          // one's end doesn't shut it.
          key={opened.press}
          name={name}
          gallery={gallery}
          pressShuts={pressShuts}
          library={library}
          landOn={landOn}
          // From what's open by then: shut while it fades in, it does both.
          onEntered={() => setOpened((now) => now && { ...now, entered: true })}
          onLeaving={() => {
            setOpened((now) => now && { ...now, leaving: true });
            land();
          }}
          onShut={() => setOpened(null)}
        />
      )}
    </>
  );

  return { ask, open, viewer };
}
