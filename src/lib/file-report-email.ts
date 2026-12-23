// The file cleanup's one report to Julian (src/lib/file-sweep.ts): every
// stored file no project or booking uses, with the day each would go, and how
// to have the site delete files like these or stop looking for them. Plain
// text, so the statement to run copies as it is written. Pure; it is sent from
// file-sweep-store.ts.

import { formatHumanDate, studioDayOf } from "./field-format";
import { SWEEP_KEYS, SWEPT_FOLDERS, type SweepReport, type UnlinkedFile } from "./file-sweep";

// The most files it names.
export const MOST_NAMED = 100;

const TURN_ON =
  `insert into app_settings (key, value) values ('${SWEEP_KEYS.mode}', '"on"') ` +
  "on conflict (key) do update set value = excluded.value;";

// A file's folder and name on one line. Anyone can name a questionnaire
// upload, and a line break in a name could pass for a line of the email, so
// each run of spaces, controls and invisible characters is one space.
const onOneLine = (pathname: string) => pathname.replace(/[\p{C}\p{Z}]+/gu, " ").trim();

function fileLine(file: UnlinkedFile, today: string): string {
  // A day already past is today: nothing goes before the cleanup is on.
  const goes = file.goesOn < today ? today : file.goesOn;
  return `${onOneLine(file.pathname)}, uploaded ${formatHumanDate(studioDayOf(file.uploadedAt))}, would go ${formatHumanDate(goes)}`;
}

export function fileReportEmail({ files, noneLinked, heldBack, today }: SweepReport): { subject: string; text: string } {
  const groups = SWEPT_FOLDERS.map((swept) => ({ ...swept, files: files.filter((f) => f.folder === swept.folder) }));
  const lines = groups.flatMap((group) => group.files).map((file) => fileLine(file, today));
  const more = lines.length - MOST_NAMED;
  return {
    subject:
      files.length === 1
        ? "1 stored file isn't linked to a project"
        : `${files.length} stored files aren't linked to a project`,
    text: [
      "These uploads aren't on any project, and no answers saved on one use them. A questionnaire upload may be from a form that isn't sent yet, or from answers that reached you only by email. Nothing has been deleted.",
      ...(noneLinked
        ? [
            "No stored file is linked to any project." +
              (heldBack ? " Until one is, nothing is deleted, even with this turned on." : ""),
          ]
        : []),
      groups
        .filter((group) => group.files.length > 0)
        .map((group) => `${group.label}: ${group.files.length}. Each would go after ${group.days} days unlinked.`)
        .join("\n"),
      [...lines.slice(0, MOST_NAMED), ...(more > 0 ? [`and ${more} more`] : [])].join("\n"),
      "To see or save one, open the project in Vercel, then Storage.",
      [
        "To have the site delete files like these every day, run this in Supabase:",
        TURN_ON,
        `To stop checking for them, run it with '"off"'.`,
      ].join("\n"),
    ].join("\n\n"),
  };
}
