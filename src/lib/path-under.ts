// Whether an address is a page or one under it. The next word counts whole, so
// /studios isn't under /studio.
export const isUnder = (path: string | null | undefined, parent: string) =>
  path === parent || !!path?.startsWith(`${parent}/`);
