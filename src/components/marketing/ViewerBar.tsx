// The bar over an open photo or film: the gallery's name, and Close. It's on the
// dark from the press (useViewer), before the viewers' library is there, so it
// never imports it.

import type { Ref } from "react";
import Button from "@/components/ui/Button";

type Props = {
  gallery: string;
  onClose: () => void;
  closeRef?: Ref<HTMLButtonElement>;
};

export default function ViewerBar({ gallery, onClose, closeRef }: Props) {
  return (
    <div className="absolute inset-x-0 top-0 flex h-(--viewer-bar) items-center justify-between gap-6 px-6 wide:px-10">
      {/* A long name is cut short, so Close never moves, and where there's room
          at the sides it leaves the middle to a photo's count (PhotoViewer). */}
      <p className="min-w-0 truncate wide:max-w-[calc(50%-3rem)] wide:font-serif wide:text-[1.3125rem]">{gallery}</p>
      <Button ref={closeRef} variant="dark" onClick={onClose}>
        Close
      </Button>
    </div>
  );
}
