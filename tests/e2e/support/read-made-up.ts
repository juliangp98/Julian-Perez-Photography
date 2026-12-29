// Every read-out of a set of answers to a made-up form, or to a real one with
// made-up questions retired: what the hub, the portal, the AI, a second
// photographer, the owner's alert, the file route, "Sharing online" and the
// shoot plan make of them. In a process of its own (run-script.ts), since it
// changes the forms and the retired list for as long as it runs.

import "./offline";
import { answerChanges } from "../../../src/lib/answer-changes";
import { projectFiles, type ProjectFile } from "../../../src/lib/project-files";
import { buildAnswerDigest, buildAnswerGroups, shootAnswers, type AnswerGroup } from "../../../src/lib/questionnaire-digest";
import { differingAnswers, type Answers } from "../../../src/lib/questionnaire-merge";
import { QUESTIONNAIRES, getQuestionnaire, type QuestionnaireSlug, type Section } from "../../../src/lib/questionnaires";
import { RETIRED_QUESTIONS, type RetiredQuestion } from "../../../src/lib/retired-questions";
import { sharingSaid } from "../../../src/lib/sharing-words";
import { FORM_HOMES, type Home } from "../../../src/lib/shoot-plan";
import { planFiles, type PlanFile } from "../../../src/lib/shoot-plan-files";
import { shootPlan, type ShootPlan } from "../../../src/lib/shoot-plan-pages";
import { BLOB_STORE_HOST } from "./blob";

export type MadeUp = {
  service: QuestionnaireSlug;
  // In place of the form's own sections, and of its retired questions.
  sections?: Section[];
  retired?: RetiredQuestion[];
  // Where the shoot plan has them, beside the form's own.
  homes?: Record<string, Home>;
  answers: Answers;
};
export type ReadOuts = {
  hub: AnswerGroup[] | null;
  portal: AnswerGroup[] | null;
  digest: string | null;
  brief: string | null;
  second: string | undefined;
  secondSees: AnswerGroup[] | null;
  alert: { label: string; was: string; now: string }[];
  files: ProjectFile[];
  secondFiles: ProjectFile[];
  sharing: ReturnType<typeof sharingSaid>;
  // Julian's own shoot plan, then the copy to hand over, and what there is to
  // tick for each.
  plans: ShootPlan[];
  planFiles: PlanFile[][];
};

const { service, sections, retired, homes, answers } = JSON.parse(process.argv[2]) as MadeUp;
if (sections) QUESTIONNAIRES[service] = { ...QUESTIONNAIRES[service]!, sections };
if (retired) RETIRED_QUESTIONS[service] = retired;
Object.assign(FORM_HOMES[service], homes);

const form = getQuestionnaire(service)!;
const snapshot = JSON.stringify(answers);
const second = shootAnswers(service, snapshot);
const filesOf = (questionnaireSnapshot: string | undefined) =>
  projectFiles({ serviceType: service, questionnaireSnapshot }, BLOB_STORE_HOST, { answers: true });
const project = { id: "p1", serviceType: service, questionnaireSnapshot: snapshot };
const out: ReadOuts = {
  hub: buildAnswerGroups(service, snapshot, { projectId: "p1" }),
  portal: buildAnswerGroups(service, snapshot),
  digest: buildAnswerDigest(service, snapshot),
  brief: buildAnswerDigest(service, snapshot, { forShoot: true }),
  second,
  secondSees: buildAnswerGroups(service, second ?? "{}", { projectId: "p1" }),
  alert: answerChanges(form, differingAnswers(form, {}, answers).map((id) => ({ id, now: answers[id] }))),
  files: filesOf(snapshot),
  secondFiles: filesOf(second),
  sharing: sharingSaid(snapshot),
  plans: [true, false].map((full) => shootPlan({ project, full, made: new Date("2027-06-02T15:00:00Z") })),
  planFiles: [true, false].map((full) => planFiles({ project, full, storeHost: BLOB_STORE_HOST })),
};
process.stdout.write(`\n${JSON.stringify(out)}`);
