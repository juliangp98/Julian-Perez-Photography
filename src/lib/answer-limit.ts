// The longest text the public forms take in one box, and the line that says a
// text is too long, naming its question. It imports nothing, so the inquiry
// form checks its message without loading the questionnaires. A
// questionnaire's own answers are checked by tooLongAnswer in
// src/lib/questionnaire-input.ts.

// Keeps the emails and the plan PDF a sensible size.
export const ANSWER_MAX = 5000;
export const INQUIRY_MESSAGE_MAX = ANSWER_MAX;

// The inquiry form's question for the message.
export const INQUIRY_MESSAGE_LABEL = "Tell me about your vision";

// What a visitor reads about a text over the limit. An answer to no question
// of the form's is named in general words, never by its field's name.
export function tooLongLine(question?: string): string {
  const keep = `Keep it under ${ANSWER_MAX.toLocaleString("en-US")} characters.`;
  return question ? `Your answer to “${question}” is too long. ${keep}` : `One of your answers is too long. ${keep}`;
}

// Why the inquiry's message can't be sent as it is, or null when it can.
export function tooLongMessage(message: string): string | null {
  return message.length > INQUIRY_MESSAGE_MAX ? tooLongLine(INQUIRY_MESSAGE_LABEL) : null;
}
