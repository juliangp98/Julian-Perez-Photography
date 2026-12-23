// What the browser's forms need to know of a booking: the longest name one
// takes, and what a session's form leaves out. Pure, with no imports, so a
// client's page ships these two alone. The rest of a booking's rules
// (src/lib/bookings.ts) bring the email templates with them.

// The longest name a booking takes (its table's check).
export const BOOKING_LABEL_MAX = 100;

// The questionnaire fields a booking's session's keyed form leaves out
// (bookingSessionForm in src/lib/form-key.ts): the package (the owner sets a
// session's package, or the one that includes it) and the generated "Related
// sessions" prompt (the booking already holds them). The form also drops them
// from a restored draft, so an answer the client gave elsewhere never decides
// what this form shows.
export const BOOKING_FORM_OMITS: readonly string[] = ["package", "bundleInterest"];
