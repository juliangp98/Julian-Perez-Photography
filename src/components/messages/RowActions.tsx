"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

const RowLeft = createContext<(() => void) | null>(null);

// Tells a row's buttons that the row has moved to another project
// (MoveMessage). Null outside RowActions.
export const useRowLeft = () => useContext(RowLeft);

// What the owner can do with one row of a thread: `children`, the buttons that
// act on it here (Release, Confirm, Reply), and `move`, its Move control. The
// page isn't refreshed after a move, so the row stays until the next load, and
// its other buttons go with the message: each would act on a row this project
// no longer has.
export default function RowActions({ move, children }: { move: ReactNode; children: ReactNode }) {
  const [left, setLeft] = useState(false);
  const leave = useCallback(() => setLeft(true), []);
  return (
    <RowLeft value={leave}>
      {!left && children}
      {move}
    </RowLeft>
  );
}
