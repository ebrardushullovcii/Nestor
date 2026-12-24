import {
  LiveCallReviewSchema,
  LivePracticePointSchema,
  LiveReviewedAnswerSchema,
  type LiveCallReview,
  type LiveReviewedAnswer,
} from "@nestor/contracts";

type Item = Record<string, unknown>;
/** The part of a shared schema that is needed here. */
interface Schema<T> {
  safeParse(value: unknown): {
    readonly data?: T;
    readonly error?: {
      readonly issues: readonly {
        readonly code: string;
        readonly path: readonly (string | number)[];
        readonly maximum?: number | bigint;
      }[];
    };
  };
}

export interface ReviewReply extends Omit<LiveCallReview, "answers"> {
  /** `line` is the number the AI gave, not yet the line's id. */
  readonly answers: readonly (LiveReviewedAnswer & { line: number | null })[];
  readonly pictures: readonly { ref: string; shows: string }[];
}

const isItem = (value: unknown): value is Item =>
  !!value && typeof value === "object" && !Array.isArray(value);

function parsed(text: string): unknown {
  // Line breaks inside a text and a comma too many are the usual mistakes.
  const mended = text.replace(/\s+/gu, " ").replace(/,\s*([}\]])/gu, "$1");
  for (const attempt of [text, mended])
    try {
      return JSON.parse(attempt);
    } catch {
      // The next attempt, or nothing.
    }
  return undefined;
}

/** The objects without others in them, from a reply that broke off or has a mistake in one of them. */
function piecesOf(text: string): Item {
  const pieces = (text.match(/\{[^{}]*\}/gu) ?? []).map(parsed).filter(isItem);
  return {
    answers: pieces.filter((piece) => "label" in piece),
    practice: pieces.filter((piece) => "title" in piece),
    pictures: pieces.filter((piece) => "shows" in piece),
  };
}

const listOf = (value: unknown) =>
  Array.isArray(value) ? value.filter(isItem) : [];

/** The item as the app stores it. A text that is too long is shortened; anything else wrong drops the item. */
function valid<T>(schema: Schema<T>, item: Item): T | undefined {
  const known: Item = Object.fromEntries(
    Object.entries(item).filter(([, value]) => value !== null),
  );
  const first = schema.safeParse(known);
  if (!first.error) return first.data;
  for (const issue of first.error.issues) {
    const key = String(issue.path[0]);
    const value = known[key];
    if (issue.code === "too_big" && typeof value === "string")
      known[key] = value.trim().slice(0, Number(issue.maximum));
  }
  return schema.safeParse(known).data;
}

const numberIn = (value: unknown) =>
  Number(/\d+/u.exec(String(value))?.[0]) || null;

function answerOf(item: Item) {
  const label = String(item.label)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/gu, "_");
  const answer = valid(LiveReviewedAnswerSchema, {
    ...item,
    label,
    lineId: null,
  });
  return answer ? [{ ...answer, line: numberIn(item.line) }] : [];
}

function pictureOf({ id, shows }: Item) {
  const text = typeof shows === "string" ? shows.trim() : "";
  return text ? [{ ref: String(id), shows: text.slice(0, 300) }] : [];
}

/** What can be used of the AI's reply. Null when that is nothing. */
export function readReviewReply(text: string): ReviewReply | null {
  const body = parsed(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  const reply =
    isItem(body) && Array.isArray(body.answers) ? body : piecesOf(text);
  const given = listOf(reply.answers);
  const answers = given.flatMap(answerOf);
  // A call without any question is a review too, a reply without its list isn't.
  if (!answers.length && (given.length || reply !== body)) return null;
  const again = valid(LiveCallReviewSchema, { again: reply.again })?.again;
  return {
    answers,
    practice: listOf(reply.practice)
      .flatMap((item) => valid(LivePracticePointSchema, item) ?? [])
      .slice(0, 3),
    again: again ?? "",
    pictures: listOf(reply.pictures).flatMap(pictureOf),
  };
}
