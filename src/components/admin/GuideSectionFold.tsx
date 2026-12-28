import type { ReactNode } from "react";
import Fold from "@/components/ui/Fold";
import type { GuideSection } from "@/lib/discovery-guides";

// The family sections open by default; the shared framework starts folded.
export const OPEN_SECTIONS = new Set(["people", "event", "priorities", "film"]);

// One section of a discovery-call guide, folded: its title and minutes, an
// optional lead line (the AI's tailored opener on a project), the talking
// points, then whatever the caller puts under them (the Call tab's answer
// boxes, or the Content page's list of questions). No hooks, so a server page
// and the Call tab's client component draw it alike.
export default function GuideSectionFold({
  section,
  lead,
  children,
}: {
  section: GuideSection;
  lead?: string;
  children?: ReactNode;
}) {
  return (
    <Fold title={section.title} note={section.minutes} open={OPEN_SECTIONS.has(section.id)}>
      <div className="space-y-4">
        {lead && <p className="text-accent-text">{lead}</p>}
        {section.say && section.say.length > 0 && (
          <ul className="list-disc space-y-1 pl-5 text-muted">
            {section.say.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
        {children}
      </div>
    </Fold>
  );
}
