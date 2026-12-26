/** The languages that AI can write in. Any other one can be typed. Also used by the page. */
export const LANGUAGES = ["English", "French", "Spanish", "Portuguese", "German", "Italian", "Dutch", "Polish", "Russian", "Ukrainian", "Turkish", "Indonesian", "Vietnamese", "Chinese", "Japanese", "Korean"];

/** The name of a language, or undefined. It goes into the instructions of the model, and a world can come from someone else. */
export function languageIn(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.trim() : "";
  return name.length <= 40 && /^\p{L}[\p{L}\p{M} ()'’-]*$/u.test(name) ? name : undefined;
}
