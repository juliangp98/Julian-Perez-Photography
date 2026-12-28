"use client";

// Drafts, reviews and saves alt text for a portfolio gallery's images. Generate
// uses the vision model (/api/admin/draft-alt) one image at a time; Save stores
// an override (/api/admin/save-alt) that wins over the image's own alt. A photo
// that got no alt text, or a save that didn't take, says so on its own row, and
// the row's text stays as it was.
//
// "Generate all" goes down the gallery and stops at the first request that's
// refused (signed out, too many requests, the provider down), since the rest
// would be too. The line under its button says how far it got, and the next
// press goes on from there, so what's already drafted and edited isn't redone,
// and it passes over a photo whose text was written by hand.
// A photo the provider fails on twice running says so on its row and is passed
// over, so it can't hold up the rest. Choosing another gallery ends it.

import { useRef, useState } from "react";
import Image from "next/image";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { compactInputClass } from "@/components/ui/fields/Field";
import SelectField from "@/components/ui/fields/SelectField";
import { postJson } from "@/lib/post-json";

type Img = { src: string; alt: string };
export type AltGallery = { slug: string; title: string; images: Img[] };

type RowStatus = "idle" | "generating" | "saving" | "saved" | "error";
// `error` is the line for a row whose status is "error".
type Row = { alt: string; status: RowStatus; error?: string };

const NO_ALT = "No alt text came back. Try again, or write it yourself.";
const NOT_SAVED = "Couldn't save. Try again.";

const input = `w-full ${compactInputClass}`;

export default function AltDrafter({ galleries }: { galleries: AltGallery[] }) {
  const [slug, setSlug] = useState("");
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [bulk, setBulk] = useState(false);
  // The photo the last "Generate all" stopped at, by its place, and why.
  const [stopped, setStopped] = useState<{ at: number; why: string } | null>(null);
  // Which "Generate all" is current: one for a gallery left behind ends.
  const bulkRun = useRef(0);
  // The photos whose text was written by hand since it was last drafted.
  const byHand = useRef(new Set<string>());

  const gallery = galleries.find((g) => g.slug === slug);

  function selectGallery(s: string) {
    setSlug(s);
    const g = galleries.find((x) => x.slug === s);
    const init: Record<string, Row> = {};
    for (const img of g?.images ?? []) {
      init[img.src] = { alt: img.alt, status: "idle" };
    }
    setRows(init);
    byHand.current.clear();
    bulkRun.current++;
    setBulk(false);
    setStopped(null);
  }

  function patch(src: string, p: Partial<Row>) {
    setRows((prev) => ({ ...prev, [src]: { ...prev[src], ...p } }));
  }

  // Drafts one photo's alt text into its row. Returns a request that was
  // refused, for the caller to say so where it was asked for, or null.
  async function draftAlt(src: string) {
    patch(src, { status: "generating" });
    const answer = await postJson(
      "/api/admin/draft-alt",
      { slug, src },
      { fallback: "Couldn't generate alt text. Try again.", typed: false },
    );
    if (!answer.ok) {
      patch(src, { status: "idle" });
      return answer;
    }
    const { drafted, alt } = answer.json;
    if (drafted && typeof alt === "string" && alt) {
      byHand.current.delete(src);
      patch(src, { alt, status: "idle" });
    } else patch(src, { status: "error", error: NO_ALT });
    return null;
  }

  async function generate(src: string) {
    const refused = await draftAlt(src);
    if (refused) patch(src, { status: "error", error: refused.error });
  }

  async function save(src: string) {
    const alt = rows[src]?.alt?.trim();
    if (!alt) return;
    patch(src, { status: "saving" });
    const answer = await postJson("/api/admin/save-alt", { slug, src, alt }, { fallback: NOT_SAVED });
    if (answer.ok && answer.json.saved) patch(src, { status: "saved" });
    else patch(src, { status: "error", error: answer.ok ? NOT_SAVED : answer.error });
  }

  async function generateAll() {
    if (!gallery) return;
    const run = ++bulkRun.current;
    const before = stopped?.at;
    setBulk(true);
    setStopped(null);
    for (const [i, { src }] of gallery.images.entries()) {
      if (i < (before ?? 0) || byHand.current.has(src)) continue;
      const refused = await draftAlt(src);
      if (run !== bulkRun.current) return;
      if (!refused) continue;
      if (i !== before || refused.status < 500) {
        setStopped({ at: i, why: refused.error });
        break;
      }
      patch(src, { status: "error", error: refused.error });
    }
    setBulk(false);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-[1_1_16rem]">
          <SelectField
            id="al-gallery"
            label="Gallery"
            value={slug}
            onChange={selectGallery}
            placeholder="Choose a gallery…"
            clearable
            options={galleries.map((g) => ({
              value: g.slug,
              label: `${g.title} (${g.images.length})`,
            }))}
          />
        </div>
        {gallery && gallery.images.length > 0 && (
          <Button
            variant="main"
            onClick={generateAll}
            loading={bulk}
            loadingLabel="Generating…"
          >
            Generate all
          </Button>
        )}
      </div>
      {gallery && stopped && (
        <FormStatus
          state="error"
          error={`Stopped at photo ${stopped.at + 1} of ${gallery.images.length}. The next try goes on from there. ${stopped.why}`}
          className="block"
        />
      )}

      {gallery && gallery.images.length === 0 && (
        <p className="text-muted">
          No images imported into this gallery yet.
        </p>
      )}

      {gallery && gallery.images.length > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {gallery.images.map((img) => {
            const row = rows[img.src] ?? { alt: img.alt, status: "idle" };
            return (
              <li
                key={img.src}
                className="flex flex-wrap items-start gap-4 py-4 last:pb-0"
              >
                <Image
                  src={img.src}
                  alt=""
                  width={56}
                  height={56}
                  className="h-14 w-14 shrink-0 rounded object-cover"
                />
                <div className="flex-1 min-w-[14rem] space-y-2">
                  <textarea
                    value={row.alt}
                    // Words typed after a save aren't saved yet.
                    onChange={(e) => {
                      const alt = e.target.value;
                      byHand.current[alt.trim() ? "add" : "delete"](img.src);
                      patch(img.src, { alt, ...(row.status === "saved" ? { status: "idle" } : {}) });
                    }}
                    rows={2}
                    // The answer replaces what's here.
                    readOnly={row.status === "generating"}
                    aria-label={`Alt text for ${img.src}`}
                    className={input}
                  />
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                    <Button
                      variant="second"
                      onClick={() => generate(img.src)}
                      loading={row.status === "generating"}
                      loadingLabel="Generating…"
                      disabled={bulk}
                    >
                      Generate
                    </Button>
                    <Button
                      variant="main"
                      size="sm"
                      onClick={() => save(img.src)}
                      loading={row.status === "saving"}
                      loadingLabel="Saving…"
                      disabled={!row.alt.trim()}
                    >
                      Save
                    </Button>
                    <FormStatus
                      state={row.status === "saved" ? "ok" : row.status}
                      ok="Saved."
                      error={row.error}
                    />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
