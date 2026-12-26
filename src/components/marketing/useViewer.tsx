"use client";

// Opens a viewer (PhotoViewer, FilmViewer) over the page. A viewer brings a
// library most visits never use, so none is loaded with the page: it's asked
// for once the page is quiet, or as soon as a tile is pointed at or reached by
// key. A press darkens the screen at once, with Close on it, and the viewer
// opens over that dark when it arrives. If it can't be loaded, the dark says
// so, and the next press asks again (ui/use-on-demand.ts).
//
// The dark ground is this one alone, from the press until the viewer has faded
// (150ms, as every dialog's `fade-in`); the library's own is clear
// (globals.css). The library makes the page inert, holds its scroll and gives
// the focus back, but to whatever had it, and Safari gives a pressed button
// none. So the pressed tile is kept, and focused here.

import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import * as Sentry from "@sentry/nextjs";
import Button from "@/components/ui/Button";
import { useOnDemand, type Load } from "@/components/ui/use-on-demand";

// What every viewer is given beside what it shows.
export type ViewerProps = {
  // What a screen reader calls it.
  name: string;
  // Whether a press beside what it shows shuts it.
  pressShuts: boolean;
  // As it begins to fade, and once it has.
  onLeaving: () => void;
  onShut: () => void;
};

// How long after the press that opens it a press on the ground does nothing: a
// double click's second lands there, and would shut what the first opened.
const DOUBLE_CLICK_MS = 600;

const DIDNT_OPEN = "That didn't open. Reload the page and try again.";

// `load` is the viewer's import, kept outside the component. `ready` is false
// where nothing on the page would open in it, and it's never asked for.
export function useViewer<P extends object>(load: Load<P & ViewerProps>, { name, ready }: { name: string; ready: boolean }) {
  const { Part: Viewer, bring, ask: askAhead } = useOnDemand(load);
  const [opened, setOpened] = useState<{ props: P; tile: HTMLElement; press: number; leaving: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [pressShuts, setPressShuts] = useState(false);
  // Counts the presses and the shuts, so what was asked for by a press that's
  // over changes nothing.
  const presses = useRef(0);
  const ground = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);

  const ask = useCallback(() => {
    if (ready) askAhead();
  }, [ready, askAhead]);

  useEffect(() => {
    if (!ready) return;
    // Safari has no idle callback.
    if (typeof window.requestIdleCallback !== "function") {
      const timer = setTimeout(ask, 2000);
      return () => clearTimeout(timer);
    }
    const idle = window.requestIdleCallback(ask);
    return () => window.cancelIdleCallback(idle);
  }, [ready, ask]);

  const open = (props: P, tile: HTMLElement) => {
    const press = ++presses.current;
    setFailed(false);
    setPressShuts(false);
    setOpened({ props, tile, press, leaving: false });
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

  const giveBack = () => opened.tile.focus({ preventScroll: true });
  // Before the viewer is there.
  const cancel = () => {
    presses.current++;
    giveBack();
    setOpened(null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") cancel();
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
          className={`fade-in fixed inset-0 z-60 flex items-center justify-center bg-foreground/95 px-6 outline-none ${
            opened.leaving ? "opacity-0" : ""
          }`}
          // The viewer is a dialog of its own, so with it there this is only
          // the dark behind it.
          {...(!arrived && { role: "dialog", "aria-modal": true, "aria-label": name, onKeyDown })}
        >
          {!arrived && (
            <>
              {failed && (
                <p role="alert" className="text-center text-white">
                  {DIDNT_OPEN}
                </p>
              )}
              <Button ref={close} variant="photo" size="sm" onClick={cancel} className="absolute right-2 top-2">
                Close
              </Button>
            </>
          )}
        </div>,
        document.body,
      )}
      {Viewer &&
        createElement(Viewer, {
          ...opened.props,
          // A press while the last one fades opens a new viewer, and the old
          // one's end doesn't shut it.
          key: opened.press,
          name,
          pressShuts,
          onLeaving: () => {
            setOpened({ ...opened, leaving: true });
            giveBack();
          },
          onShut: () => setOpened(null),
        })}
    </>
  );

  return { ask, open, viewer };
}
