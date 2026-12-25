/** The fields of a bot, shared with the page. Same names and order as the character panel of SillyTavern. */
export interface BotField { key: string; label: string; hint: string; group: "main" | "more"; rows: number; always?: boolean }

/** SillyTavern keeps it apart, as a "depth prompt". */
export const NOTE = "character_note";

/** `always`: part of every message sent to the model, as the name is. */
export const BOT_FIELDS: BotField[] = [
  { key: "description", label: "Description", group: "main", rows: 12, always: true, hint: "Who the character is, body and mind. {{char}} stands for its name, {{user}} for yours." },
  { key: "first_mes", label: "First message", group: "main", rows: 8, hint: "Starts every chat, and sets the tone and length of the replies." },
  { key: "personality", label: "Personality summary", group: "main", rows: 3, always: true, hint: "A few words, optional if the description says it all." },
  { key: "scenario", label: "Scenario", group: "main", rows: 3, always: true, hint: "Where and how the chat takes place." },
  { key: NOTE, label: "Character's Note", group: "main", rows: 3, always: true, hint: "Put again near the latest messages at every reply, so the model keeps following it in a long chat. For the pace, the tone or the length of the replies. Keep it short." },
  { key: "mes_example", label: "Examples of dialogue", group: "main", rows: 6, hint: "Begin each example with <START> on its own line, then {{user}}: … and {{char}}: … lines." },
  { key: "system_prompt", label: "Main Prompt", group: "more", rows: 3, hint: "Replaces your own main prompt for this character. Usually empty." },
  { key: "post_history_instructions", label: "Post-History Instructions", group: "more", rows: 3, hint: "Replaces your own instructions placed after the chat. Usually empty." },
  { key: "creator_notes", label: "Creator's Notes", group: "more", rows: 3, hint: "For the people who use the bot. Not sent to the model." },
];
export const GREETINGS = "alternate_greetings";
