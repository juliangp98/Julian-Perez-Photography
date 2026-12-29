// The boxes under "Audio setup" on the films plan, each with whether it's
// ticked, once one of the form's choices has other words: for an answer in the
// old ones, then in the new. The first argument is [the old words, the new], as
// JSON. In a process of its own, since it changes the form for as long as it
// runs. Run with node --import tsx.

import { Children, isValidElement, type ReactNode } from "react";
import { CheckItem } from "../../../src/lib/pdf/parts";
import { WeddingFilmsPlan } from "../../../src/lib/pdf/wedding-films-plan";
import { getQuestionnaire } from "../../../src/lib/questionnaires";
import { asAskedToday } from "../../../src/lib/retired-questions";

export type Boxes = [label: string, ticked: boolean][];

const [was, now] = JSON.parse(process.argv[2]) as [string, string];
const form = getQuestionnaire("wedding-films")!;
const audio = form.sections.flatMap((s) => s.fields).find((f) => f.id === "audioSetup")!;
audio.options = audio.options!.map((option) => (option === was ? now : option));
audio.reworded = { [was]: now };

function boxesIn(node: ReactNode): Boxes {
  return Children.toArray(node).flatMap((child): Boxes => {
    if (!isValidElement<{ children?: ReactNode; label: string; checked?: boolean }>(child)) return [];
    return child.type === CheckItem ? [[child.props.label, !!child.props.checked]] : boxesIn(child.props.children);
  });
}
// The answers as the PDF is drawn from them (render.tsx).
const drawn = (pick: string) => boxesIn(WeddingFilmsPlan({ answers: asAskedToday(form, { audioSetup: [pick] }) }));
process.stdout.write(`\n${JSON.stringify([was, now].map(drawn))}`);
