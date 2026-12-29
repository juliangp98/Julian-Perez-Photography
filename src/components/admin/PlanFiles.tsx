// The maps and pictures of a shoot plan, to tick (BeforeShoot): shut until it's
// pressed, with what's on the plan and what isn't said on it either way. Each
// file's name opens it, with what it is, who sent it and the day under it. The
// booking's other sessions' come last, under their own names.

import Label from "@/components/ui/Label";
import { MADE_WITHOUT, NO_FILES, filesLine, roomLine, type PanelFile } from "@/lib/shoot-plan-lines";

export default function PlanFiles({
  files,
  isOn,
  without = false,
  disabled,
  onChange,
}: {
  files: readonly PanelFile[];
  isOn: (file: PanelFile) => boolean;
  // The plan that's ready was made without the ones that are on.
  without?: boolean;
  disabled: boolean;
  onChange: (file: PanelFile, on: boolean) => void;
}) {
  if (!files.length) return <p className="text-sm text-muted">{NO_FILES}</p>;
  const room = roomLine(files, isOn);
  return (
    <div>
      <details>
        <summary className="cursor-pointer py-2.5 wrap-anywhere">
          <span className="font-medium">Maps and pictures</span>
          <span className="ml-3 text-sm text-muted">{without ? MADE_WITHOUT : filesLine(files, isOn)}</span>
        </summary>
        <ul className="divide-y divide-border border-y border-border">
          {files.map((file, i) => {
            const id = `plan-file-${file.keys[0]}`;
            return (
              <li key={id}>
                {file.session && file.session !== files[i - 1]?.session && <Label className="mt-3">{file.session}</Label>}
                <div className="flex items-start gap-1">
                  {/* As large as any button, since the name beside it opens the file. */}
                  <label className="-ml-3 flex size-11 shrink-0 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      id={id}
                      checked={isOn(file)}
                      disabled={disabled}
                      onChange={(e) => onChange(file, e.target.checked)}
                      aria-labelledby={`${id}-name`}
                      aria-describedby={`${id}-detail`}
                      className="size-4.5 accent-foreground"
                    />
                  </label>
                  <div className="min-w-0 py-2.5 wrap-anywhere">
                    {file.href ? (
                      <a
                        id={`${id}-name`}
                        href={file.href}
                        target="_blank"
                        rel="noreferrer"
                        className="underline decoration-rule underline-offset-4 hover:text-accent-text hover:decoration-accent"
                      >
                        {file.name}
                      </a>
                    ) : (
                      <label id={`${id}-name`} htmlFor={id}>
                        {file.name}
                      </label>
                    )}
                    <span id={`${id}-detail`} className="block text-sm text-muted">
                      {file.detail}
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      </details>
      {room && <p className="mt-2 text-sm text-muted">{room}</p>}
    </div>
  );
}
