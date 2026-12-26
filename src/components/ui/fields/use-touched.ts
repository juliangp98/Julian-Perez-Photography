import { useState } from "react";

// Whether a mouse button is down. A tap counts, since a browser replays it as
// a press. A drag ends without a mouseup, and a key means the press is over.
let pressing = false;
const waiting: (() => void)[] = [];

if (typeof window !== "undefined") {
  window.addEventListener("mousedown", () => (pressing = true), true);
  for (const end of ["mouseup", "dragend", "keydown"]) {
    window.addEventListener(
      end,
      () => {
        pressing = false;
        // The click comes right after the mouseup, so what waited comes later.
        setTimeout(() => waiting.splice(0).forEach((then) => then()));
      },
      true,
    );
  }
}

// Whether a box has been left, for one that says what's wrong only then, and
// what its onBlur calls. The line it shows moves everything below it down. So
// when pressing a button is what leaves the box, the line waits for the press
// to end: shown at once, it would slide the button out from under the pointer
// and the press would be lost.
export function useTouched() {
  const [touched, setTouched] = useState(false);
  const leave = () => {
    if (pressing) waiting.push(() => setTouched(true));
    else setTouched(true);
  };
  return [touched, leave] as const;
}
