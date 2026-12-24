// How many addresses a project's Cc list holds, what a full list says, and
// what Julian reads about a surprise's partner: beside one who is on the
// project, when one can't be added yet, and what to change when it's no longer
// a surprise.
// No imports, so client components (the Cc field, the people card) read the
// same number and words the server's refusals and the store's check use.

export const CC_MAX = 5;

export const CC_FULL = `The Cc list holds up to ${CC_MAX} addresses.`;

export const PARTNER_LEFT_OUT = "Their partner is left out until the day has passed.";

export const SURPRISE_REFUSAL = "This is a surprise proposal. Add them once the day has passed.";

export const SURPRISE_OVER = "No longer a surprise? Change the session's package and name.";
