// A project's add-ons (a second photographer, an album): what was agreed on
// beside the package, billed on an ordinary invoice. The price is words as
// agreed ("$400", "$25 each"), so it is shown and never parsed or added up.
// One picked from the service's list is a copy, so a later change in Studio
// doesn't reach it. Pure.

export type ProjectAddOn = { id: string; name: string; price?: string };

export const ADD_ON_NAME_MAX = 120;
export const ADD_ON_PRICE_MAX = 60;

// What the owner reads when an add-on can't be saved. The most a project
// holds is kept by add_add_on in supabase/schema.sql.
export const ADD_ON_REFUSAL = {
  unnamed: "Name the add-on first.",
  full: "A session holds up to 20 add-ons.",
  sqlMissing: "Run the add-ons SQL first.",
};

// An add-on in words: "Second photographer, $400", or its name alone.
export const addOnText = (a: Pick<ProjectAddOn, "name" | "price">) =>
  [a.name, a.price].filter(Boolean).join(", ");
