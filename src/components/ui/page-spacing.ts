// The space a public page keeps around itself and between its parts, as class
// strings: a phone's first, then a wider screen's from `sm`. In a file of its
// own for the reason given in tab-look.ts.

// Above a page's first line and under its last.
export const pageEnds = "pt-8 pb-16 sm:pt-16 sm:pb-20";

// The page's column, with its ends.
export const pageBox = `max-w-7xl mx-auto px-6 enlarged:px-3 lg:px-10 ${pageEnds}`;

// Above what a page is there to show (a gallery's photos), which stands closer
// to its title than a group does.
export const showGap = "mt-6 sm:mt-10";

// Above each group on a page (a divider and its cards, the add-ons, the
// questions).
export const groupGap = "mt-16 sm:mt-22";

// Above the first group of a page that lists groups and nothing else, which
// stands closer to the page's title than the groups do to each other, and above
// the closing block of a gallery with nothing on it.
export const firstGroupGap = "mt-12 sm:mt-16";

// Above each titled part of Home, and above the block that closes a page.
export const sectionGap = "mt-18 sm:mt-28";
