import type { Ref } from "react";

// The header's word at the right on a phone, which opens a menu that fills the
// screen (FullMenu). `className` hides it where the computer's words begin.
export default function MenuButton({
  ref,
  open,
  onOpen,
  className,
}: {
  ref: Ref<HTMLButtonElement>;
  open: boolean;
  onOpen: () => void;
  className: string;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={`inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-end text-base font-medium ${className}`}
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-expanded={open}
    >
      Menu
    </button>
  );
}
