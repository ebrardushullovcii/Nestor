/**
 * Layout for a recorded "Answer sheet:" (a handoff's list of the answers it
 * entered). Presentation only: every recorded word is shown, and Copy
 * answers copies the items as recorded.
 */

/**
 * Splits a recorded answer sheet into one item per question. Items are
 * comma-separated and may start in lower case ("legally authorized in India
 * No, sponsorship needed in India Yes"), so a comma followed by any word
 * starts a new item; a single capitalised word after a comma stays with the
 * item before it ("Berlin, Germany"). Every word recorded is kept.
 */
export function splitAnswerSheetItems(sheet: string): string[] {
  const hasExplicitSeparator = /;\s*|\n+/u.test(sheet);
  const rawParts = hasExplicitSeparator
    ? sheet.split(/;\s*|\n+/u)
    : sheet.split(/,\s+/u);
  const items: string[] = [];
  for (const raw of rawParts) {
    const part = raw.trim();
    if (!part) continue;
    const continuesPrevious =
      !hasExplicitSeparator &&
      items.length > 0 &&
      (/^[\p{Lu}][\p{L}'’.-]*$/u.test(part) ||
        /^(?:and|or|but|nor|yet)\b/iu.test(part));
    if (continuesPrevious) items[items.length - 1] += `, ${part}`;
    else items.push(part);
  }
  return items;
}

const SECTION_SEPARATOR = /\s+[—–›]\s+/u;

/**
 * "Availability — Availability — Preferred start date *" reads as
 * "Availability — Preferred start date": a section repeated by the form's
 * own label path is shown once, and the required-field star is dropped.
 */
export function cleanFormLabel(label: string): string {
  const parts: string[] = [];
  for (const part of label.split(SECTION_SEPARATOR)) {
    const trimmed = part.replace(/\s*\*+$/u, "").trim();
    if (!trimmed) continue;
    if (parts[parts.length - 1]?.toLowerCase() !== trimmed.toLowerCase())
      parts.push(trimmed);
  }
  const joined = (parts.join(" — ") || label.trim()).replace(
    /\s*[-–—=]+$/u,
    "",
  );
  // Raw keys ("first_name", "phoneCountry") read as words.
  const words =
    /^[\p{L}\d]+(?:[_.-][\p{L}\d]+)+$|^\p{Ll}+(?:\p{Lu}\p{Ll}*)+$/u.test(joined)
      ? joined
          .replace(/[_.-]+/gu, " ")
          .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
          .toLowerCase()
      : joined;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const cleanLabel = cleanFormLabel;

/** Answers that end an item: "… in India No", "… group None of the above". */
const SHORT_ANSWER =
  /^(.+?)\s+(yes|no|n\/a|true|false|none|none of the above|not applicable|prefer not to (?:say|answer)|[$€£]?\d[\d.,]*\s*[kK%+]?(?:\s*[A-Z]{3})?)$/iu;
/** A value with its own shape: an email, a link or a phone number. */
const SHAPED_VALUE =
  /^(.+?)\s+(\S+@\S+\.\S+|https?:\/\/\S+|(?:www\.)?[\w-]+\.[a-z]{2,}\/\S*|\+?\d[\d\s().-]{5,}\d)$/iu;
/** A label that ends in the field it names: "Preferred First Name Ebrar". */
const LABEL_THEN_VALUE =
  /^(.*\b(?:name|e-?mail|phone|mobile|country|city|location|address|linkedin|github|portfolio|website|url|company|employer|title|salary|pronouns|gender|group|date))\s+(.+)$/iu;

const PROSE_CONNECTOR =
  /\b(?:or|and|as|via|from|with|that|which|would|need|work|remotely|available)\b/iu;

/**
 * One answer sheet item as a Question / Answer row: "question: answer",
 * "question? answer", "label * answer", a trailing email/link/phone, a
 * trailing short answer, "question - answer", or a short field label followed
 * by its value. Free-form prose stays one readable full-width line.
 */
export function splitAnswerSheetRow(item: string): {
  question: string;
  answer: string | null;
} {
  const row = (question: string, answer: string) => ({
    question: cleanLabel(question),
    answer: answer.trim(),
  });
  const marked = /^(.+?)(?::|\?)\s*(.+)$/u.exec(item);
  if (marked?.[1] && marked[2] && !/^\/\//u.test(marked[2])) {
    const question =
      item.charAt(marked[1].length) === "?" ? `${marked[1]}?` : marked[1];
    return row(question, marked[2]);
  }
  const starred = /^(.+?)\s*\*\s+(.+)$/u.exec(item);
  if (starred?.[1] && starred[2]) return row(starred[1], starred[2]);
  // The last dash splits: "Availability — Start date — Now" keeps the
  // section path ("Availability — Start date") in the label.
  const LAST_DASH = /^(.+)\s[-–—=]\s(.+)$/u;
  for (const pattern of [SHAPED_VALUE, SHORT_ANSWER, LAST_DASH]) {
    const match = pattern.exec(item);
    if (match?.[1] && match[2]) return row(match[1], match[2]);
  }
  const labelMatch = LABEL_THEN_VALUE.exec(item);
  if (labelMatch?.[1] && labelMatch[2]) {
    const label = labelMatch[1].trim();
    const value = labelMatch[2].trim();
    const wordCount = label.split(/\s+/u).length;
    if (
      wordCount <= 4 &&
      label.length <= 40 &&
      !PROSE_CONNECTOR.test(label) &&
      !/^of\b/iu.test(value)
    ) {
      return row(label, value);
    }
  }
  return { question: item, answer: null };
}
