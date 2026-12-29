"use client";

import Button from "@/components/ui/Button";
import FullMenu from "./FullMenu";
import { COMPUTER, PHONE_MENU } from "./menu-data";

// The site's menu on a phone: its pages, then Inquire and the way to the chat.
export default function PhoneMenu({
  siteName,
  path,
  onLeave,
  onAsk,
  onClose,
}: {
  siteName: string;
  path: string | null;
  onLeave: () => void;
  // The visitor would rather ask the assistant, which opens once the menu has
  // shut. Not given where there's none to ask.
  onAsk?: () => void;
  onClose: () => void;
}) {
  return (
    <FullMenu
      siteName={siteName}
      home="/"
      path={path}
      places={PHONE_MENU}
      until={COMPUTER}
      onLeave={onLeave}
      onClose={onClose}
      foot={({ follow, shut }) => (
        <div className="mx-auto mt-auto flex w-full max-w-7xl flex-col gap-3 px-6 enlarged:px-3 pb-7">
          <Button href="/inquire" onClick={follow} variant="main">
            Inquire
          </Button>
          {onAsk && (
            <Button
              variant="second"
              onClick={() => {
                onAsk();
                shut();
              }}
              className="self-center"
            >
              Ask a quick question
            </Button>
          )}
        </div>
      )}
    />
  );
}
