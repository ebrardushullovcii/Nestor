import type { NeedsYouTriage } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import type { TriageUnit } from "../cards/triage-card-order";

export function triageSelectedItems({
  setSelected,
  selected,
  all,
  triage,
  chosen,
  busy,
  setTogether,
}: {
  setSelected: Dispatch<SetStateAction<ReadonlySet<number>>>;
  selected: ReadonlySet<number>;
  all: TriageUnit[];
  triage: NeedsYouTriage;
  chosen: number[];
  busy: boolean;
  setTogether: Dispatch<
    SetStateAction<{ taskIds: number[]; formText?: string } | undefined>
  >;
}) {
  const toggle = (ids: readonly number[], on: boolean) =>
    setSelected((value) => {
      const next = new Set(value);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const isOn = (ids: readonly number[]) =>
    ids.length > 0 && ids.every((id) => selected.has(id));
  const closedChosen = all
    .filter((unit) => unit.closed && unit.ids.some((id) => selected.has(id)))
    .flatMap((unit) => unit.ids);
  // Parked items count too: the sweep archives every closed one.
  const closedAll = [
    ...all.filter((unit) => unit.closed).flatMap((u) => u.ids),
    ...triage.parked.filter((item) => item.closed).map((item) => item.task.id),
  ];
  const olderUnits = all.filter((unit) => unit.older);
  const olderIds = olderUnits.flatMap((unit) => unit.ids);
  // A question can still be useful as a saved answer after its last form
  // stopped. There is then no waiting application to run a recheck on.
  const recheckable = all.filter(
    (unit) => unit.question && unit.waiting > 0 && !unit.rechecking,
  );
  const olderQuestions = recheckable.filter((unit) => unit.older);
  const olderQuestionIds = olderQuestions.flatMap((unit) => unit.ids);
  const olderRoles = new Set(olderUnits.flatMap((unit) => unit.roles)).size;
  const quickGroups = QUICK.map(({ key, label }) => ({
    key,
    label,
    ids: all.filter((unit) => unit[key]).flatMap((unit) => unit.ids),
  })).filter(({ ids }) => ids.length > 0);
  const archivable = chosen.length ? closedChosen : closedAll;
  const questionUnits = all.filter((unit) => unit.question);
  const questions = questionUnits
    .flatMap((unit) => unit.ids)
    .filter((id) => !chosen.length || selected.has(id));
  const selectedQuestionUnits = recheckable.filter((unit) =>
    unit.ids.some((id) => selected.has(id)),
  );
  const selectedQuestions = selectedQuestionUnits
    .flatMap((unit) => unit.ids)
    .filter((id) => selected.has(id));
  // One question can cover several forms, each with a different reply.
  const [firstQuestion] = questions;
  const canAnswerTogether =
    questions.length > 1 ||
    (firstQuestion !== undefined &&
      all.some((item) => item.waiting > 1 && item.ids.includes(firstQuestion)));
  const relatedReview = (id: number) => {
    if (chosen.length) return null;
    const match = triage.relatedChoices?.find((group) =>
      group.taskIds.includes(id),
    );
    if (!match || match.sharedCard || !questions.includes(id)) return null;
    const taskIds = match.taskIds.filter((taskId) =>
      questions.includes(taskId),
    );
    if (taskIds.length < 2) return null;
    return (
      <button
        type="button"
        className="w-fit text-left text-sm font-medium text-primary underline underline-offset-4"
        disabled={busy}
        onClick={() => setTogether({ taskIds, formText: match.formText })}
      >
        Review {taskIds.length} questions together
      </button>
    );
  };
  return {
    toggle,
    isOn,
    olderQuestions,
    selectedQuestionUnits,
    closedChosen,
    archivable,
    olderUnits,
    olderIds,
    olderQuestionIds,
    olderRoles,
    quickGroups,
    questions,
    selectedQuestions,
    firstQuestion,
    canAnswerTogether,
    relatedReview,
  };
}

const QUICK = [
  { key: "antiBot", label: "Site checks" },
  { key: "closed", label: "Closed" },
  { key: "roleSpecific", label: "For one employer" },
] as const;
