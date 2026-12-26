import Link from "next/link";
import Panel from "@/components/ui/Panel";
import { STUDIO_TIME_ZONE, formatHumanDate } from "@/lib/field-format";
import type { Earlier } from "@/lib/form-key";

// The line above the first question of a form whose project has answers. To
// its client or partner, signed in, the form shows them. From the emailed
// link it shows none, so the line says what a send does and where to sign in:
// the project's portal page, whose questionnaire button opens the form signed
// in. A form opened short isn't told whether there are any, so its line asks.
export default function EarlierNotice({ earlier, projectId }: { earlier: Earlier; projectId?: string }) {
  const day = formatHumanDate(earlier.at, { timeZone: STUDIO_TIME_ZONE, withYear: false });
  const signIn = (
    <Link href={`/portal/projects/${projectId}`} className="underline underline-offset-4 hover:text-accent">
      Sign in
    </Link>
  );
  return (
    <Panel tone="accent" className="mt-8 text-sm">
      {earlier.by === "signed-in" ? (
        <p>{`Here's what you sent ${day ? `on ${day}` : "before"}. Change anything that's different.`}</p>
      ) : earlier.by === "short" ? (
        <p>
          {"Already sent your answers? "}
          {signIn}
          {" to see them."}
        </p>
      ) : (
        <p>
          {"You've already sent your answers. "}
          {signIn}
          {" to see them, or fill in only what's changed. Everything else stays as you sent it."}
        </p>
      )}
    </Panel>
  );
}
