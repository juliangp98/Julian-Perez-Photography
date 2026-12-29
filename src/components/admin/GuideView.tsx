import { Folds } from "@/components/ui/Fold";
import Label from "@/components/ui/Label";
import GuideSectionFold from "./GuideSectionFold";
import type { DiscoveryGuide } from "@/lib/discovery-guides";

// A discovery-call guide to read, section by section, with each section's
// questions listed rather than given answer boxes (the Content page's Call
// guides tab). The Call tab draws the same sections with GuideSectionFold.
export default function GuideView({ guide }: { guide: DiscoveryGuide }) {
  return (
    <Folds>
      {guide.sections.map((section) => (
        <GuideSectionFold key={section.id} section={section}>
          {section.questions && section.questions.length > 0 && (
            <div>
              <Label>Ask</Label>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {section.questions.map((q) => (
                  <li key={q.id}>{q.ask}</li>
                ))}
              </ul>
            </div>
          )}
        </GuideSectionFold>
      ))}
    </Folds>
  );
}
