// Imported before sanity.config.ts, which refuses to load without a project.
// Only the config's shape is read, so no project is ever reached.
process.env.NEXT_PUBLIC_SANITY_PROJECT_ID ||= "placeholder";

export {};
