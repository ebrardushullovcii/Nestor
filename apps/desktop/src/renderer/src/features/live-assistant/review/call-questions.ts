import { interviewTimeline } from "@nestor/live-assistant";
import type {
  LiveAnswerLabel,
  LiveCallPicture,
  LiveSessionRecord,
} from "@nestor/contracts";
import { askedBy, titleOf } from "../chat/asked-by";

type Exchange = ReturnType<typeof interviewTimeline>[number];

/** One question of the call and where it stands in the conversation. */
export interface CallQuestion {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly label?: LiveAnswerLabel;
  readonly at: string;
  /** The words it was asked with. */
  readonly line?: string | undefined;
  /** The answer Nestor gave to it. */
  readonly turn?: string | undefined;
}

export const answered = ({ ai }: Exchange) =>
  ai.some((turn) => turn.status !== "skipped");

/** What can be found in one row of the conversation (`data-place`). */
export const placesIn = ({ them, me, ai }: Exchange) =>
  [...them, ...me, ...ai].map(({ id }) => id).join(" ");

function questionsIn(
  entry: Exchange,
  review: LiveSessionRecord["review"],
): CallQuestion[] {
  const ids = placesIn(entry).split(" ");
  const turn = entry.ai.find(({ status }) => status !== "skipped");
  const { at } = entry;
  const reviewed = (review?.answers ?? []).flatMap((answer, index) =>
    answer.lineId && ids.includes(answer.lineId)
      ? [
          {
            id: `${answer.lineId} ${index}`,
            title: answer.question,
            label: answer.label,
            at,
            line: answer.lineId,
            turn: turn?.id,
          },
        ]
      : [],
  );
  if (reviewed.length || !turn) return reviewed;
  const line = entry.them[0]?.id;
  const who = { you: "You asked", heard: "Heard in the call", unknown: "" }[
    askedBy(turn)
  ];
  const detail = [who, turn.status === "failed" && "Answer failed"]
    .filter(Boolean)
    .join(" · ");
  return [
    { id: turn.id, title: titleOf(turn), detail, at, line, turn: turn.id },
  ];
}

/** Every question of the call in order: those reviewed, and what else Nestor was asked. */
export const callQuestions = (record: LiveSessionRecord): CallQuestion[] =>
  interviewTimeline(record).flatMap((entry) =>
    questionsIn(entry, record.review),
  );

/** The pictures that went out with the question asked in a line. */
export function picturesOf(record: LiveSessionRecord) {
  const entries = record.pictures?.length ? interviewTimeline(record) : [];
  return (lineId: string | null): readonly LiveCallPicture[] => {
    const entry =
      lineId && entries.find(({ them }) => them.some((l) => l.id === lineId));
    if (!entry) return [];
    const turns = entry.ai.map(({ id }) => id);
    return (record.pictures ?? []).filter((p) => turns.includes(p.turnId));
  };
}
