// How many addresses a project's Cc list holds, and what a full list says.
// No imports, so client components (the Cc field, the people card) read the
// same number the server's refusals and the store's check use.

export const CC_MAX = 5;

export const CC_FULL = `The Cc list holds up to ${CC_MAX} addresses.`;
