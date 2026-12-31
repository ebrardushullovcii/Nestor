/**
 * The state a screen reader hears after a row's name: Workday's prompt rows
 * read "Kosovo (+383) not checked", a chosen pill "Kosovo (+383), press
 * delete to clear value.". It is not part of the choice.
 */
const ANNOUNCED_STATE =
  /^(.*?\S)(?:,?\s+not\s+checked|,?\s*press\s+delete\s+to\s+clear\s+value)\.?\s*$/iu;

/** Spelling only: spacing, case, Unicode forms and announced state do not make a different choice. */
export function normalizeOptionLabel(value: string): string {
  const name = ANNOUNCED_STATE.exec(value)?.[1] ?? value;
  return name.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
}

// "Select…", "-- Choose one --" or a blank row holds the place of a choice.
export const PLACEHOLDER =
  /^[-–—\s.…]*(?:(?:please\s+)?(?:select|choose|pick)\b.*)?$/iu;

// A row a list shows while it fetches is not one of its choices.
// Anchored to standalone loading notices so genuine choices like "Searching for a job" are kept.
export const LOADING_ROW =
  /^\s*(?:loading|searching|fetching|please wait)(?:\s+(?:for|more))?(?:\s+(?:results?|options?|items?|matches|data|entries|pages?))?[\s.…]*$/iu;

// A whole-row empty-state sentinel rendered inside a listbox/menu (not a real option).
export const NO_RESULTS_ROW =
  /^\s*(?:no\s+(?:matching\s+)?(?:results?|options?|matches|items?)(?:\s+(?:found|available|to\s+(?:display|show)|returned))?|nothing\s+found|0\s+(?:results?|options?|matches|items?)(?:\s+(?:found|available))?)\s*[.!…]*\s*$/iu;

export const NO_RESULTS =
  /\bno\s+(?:matching\s+)?(?:options?|results?|matches|items?)(?:\s+(?:found|available|to\s+(?:display|show)|returned))?\b|\bnothing\s+found\b|\b0\s+(?:results?|options?|matches|items?)\b/iu;

/** Matches an accessible name as the label spells it, give or take spacing and case. */
export function exactName(text: string): RegExp {
  const escaped = text
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
    // Quotes inside a role-name regexp must not open a selector string.
    .replace(/'/gu, "\\x27")
    .replace(/"/gu, "\\x22")
    .replace(/\s+/gu, "\\s+");
  return new RegExp(`^\\s*${escaped}\\s*$`, "iu");
}
