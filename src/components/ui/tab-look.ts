// The looks of a tab and of a quiet link beside the tabs, as class strings. In
// a file of their own: a string exported from a "use client" file (SubNav)
// reaches a server page as a reference, and its class would be missing with no
// error.

const WORD = "inline-flex min-h-11 items-center text-[0.9375rem] transition";

// A phone has no pointer to hover with, so a press shows as `active:`.
const LINK = `${WORD} gap-1.5 hover:text-foreground active:text-foreground`;

// A way back, Sign out, "All posts →".
export const quietLink = `${LINK} text-muted`;

// The same in gold, for a way on to more of what was just shown. A color added
// to `quietLink` by a caller would lose to its own.
export const goldLink = `${LINK} text-accent-text`;

// The site's name in the bar, on one line from 20rem (Nav). Much enlarged on a
// phone it takes two, no larger than leaves room beside them for Menu.
export const siteNameLook = "font-serif text-xl tracking-tight min-[20rem]:truncate enlarged:text-[min(1.25rem,9.6vw)]";

// Words that open something, where they stand in a sentence or name a row.
export const textLink =
  "underline decoration-rule underline-offset-4 hover:text-accent-text hover:decoration-accent";

// A tab. The open one differs by its weight and the line under it, not by
// color alone. With forced colors a clear line shows as well, so the others'
// is the page's own color.
export const tabLook = (current: boolean) =>
  `${WORD} border-b-2 ${
    current
      ? "border-accent font-medium text-foreground"
      : "border-transparent text-muted hover:text-foreground active:text-foreground forced-colors:border-[Canvas]"
  }`;
