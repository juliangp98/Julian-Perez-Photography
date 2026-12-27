// The line above each group of cards: whose they are in gold, the group's
// title, and at the right a short note (how many there are, or what they
// share), which drops under the title where there's no room beside it. The gold
// words aren't a heading: the title is, and a card's name is an h3 under it.
// Server-safe.

// The title's look alone, for a part of a page whose rows have lines of their
// own.
export const groupTitle = "font-serif text-[27px] leading-tight text-balance wrap-break-word sm:text-[32px]";

// The gold words' look alone, for a card that is a whole group (SessionNames).
export const groupLabel = "text-sm uppercase tracking-[0.12em] text-accent-text";

export default function GroupDivider({ label, title, note }: { label: string; title: string; note?: string }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-1.5 border-b border-rule pb-4 sm:mb-6 sm:pb-4.5">
      <div className="min-w-0">
        <p className={groupLabel}>{label}</p>
        <h2 className={`mt-1.5 ${groupTitle}`}>{title}</h2>
      </div>
      {note && <p className="max-w-[27em] text-[15px] text-muted">{note}</p>}
    </div>
  );
}
