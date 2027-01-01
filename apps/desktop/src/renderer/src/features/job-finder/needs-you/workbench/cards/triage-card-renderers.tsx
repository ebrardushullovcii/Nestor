import type {
  NeedsYouAnswerGroup,
  NeedsYouPageGroup,
  NeedsYouTriageItem,
} from "@nestor/contracts";
import type {
  Dispatch,
  JSX,
  MouseEvent,
  ReactNode,
  RefObject,
  SetStateAction,
} from "react";
import type { WorkbenchItem } from "../../answers/role-answers/employer-review-card";
import { EmployerReviewCard } from "../../answers/role-answers/employer-review-card";
import type { useOpenPageTasks } from "../../browser-steps/page-steps";
import { PageGroup } from "../../browser-steps/page-steps";
import type { ScopedAnswer } from "../../answers/shared-answers/scoped-answer";
import type { useSettledCards } from "./settled-cards";
import { SettledCard } from "./settled-cards";
import { writeKey } from "./triage-card-order";
import { AnswerCard } from "./triage-cards";
import { WriteCard } from "../../answers/role-answers/write-card";

export function triageCardRenderers({
  busy,
  inputs,
  relatedReview,
  answerItem,
  decline,
  toggle,
  skip,
  isOn,
  settling,
  setTogether,
  answerGroup,
  settled,
  runUndo,
  openPages,
  park,
  drop,
}: {
  busy: boolean;
  inputs: RefObject<Map<string, HTMLElement>>;
  relatedReview: (id: number) => JSX.Element | null;
  answerItem: (
    item: NeedsYouTriageItem,
    answer: string,
    applicationIds: number[],
    draftRevision?: number,
  ) => Promise<boolean>;
  decline: (ids: readonly number[], card: string) => Promise<boolean>;
  toggle: (ids: readonly number[], on: boolean) => void;
  skip: (ids: readonly number[], card?: string) => Promise<boolean>;
  isOn: (ids: readonly number[]) => boolean;
  settling: (event: MouseEvent) => boolean;
  setTogether: Dispatch<
    SetStateAction<{ taskIds: number[]; formText?: string } | undefined>
  >;
  answerGroup: (
    group: NeedsYouAnswerGroup,
    answer: ScopedAnswer,
  ) => Promise<boolean>;
  settled: ReturnType<typeof useSettledCards>;
  runUndo: (
    undoId: number,
    onUndone?: (refreshed: Promise<void>) => void,
  ) => Promise<boolean>;
  openPages: ReturnType<typeof useOpenPageTasks>;
  park: (ids: readonly number[], parked: boolean) => Promise<boolean>;
  drop: (ids: readonly number[]) => void;
}) {
  const individualCard = (item: NeedsYouTriageItem) => (
    <WriteCard
      busy={busy}
      inputRef={(element) => {
        if (element) inputs.current.set(writeKey(item), element);
        else inputs.current.delete(writeKey(item));
      }}
      item={item}
      key={item.task.id}
      relatedReview={relatedReview(item.task.id)}
      onAnswer={(answer, applicationIds, revision) =>
        answerItem(item, answer, applicationIds, revision)
      }
      onDecline={() => void decline([item.task.id], writeKey(item))}
      onSelect={(on) => toggle([item.task.id], on)}
      onSkip={() => void skip([item.task.id], writeKey(item))}
      selected={isOn([item.task.id])}
      settling={settling}
    />
  );
  const writeCard = (item: WorkbenchItem) => {
    const review = item.review;
    if (!review) return individualCard(item);
    return (
      <EmployerReviewCard
        key={item.task.id}
        item={item}
        review={review}
        busy={busy}
        inputRef={(element) => {
          if (element) inputs.current.set(writeKey(item), element);
          else inputs.current.delete(writeKey(item));
        }}
        onReview={() =>
          setTogether({ taskIds: review.taskIds, formText: review.formText })
        }
        onSelect={(on) => toggle(review.taskIds, on)}
        selected={isOn(review.taskIds)}
        renderMember={individualCard}
      />
    );
  };
  const answerCard = (group: NeedsYouAnswerGroup) => (
    <AnswerCard
      busy={busy}
      group={group}
      relatedReview={relatedReview(group.lead.id)}
      inputRef={(element) => {
        if (element) inputs.current.set(group.key, element);
        else inputs.current.delete(group.key);
      }}
      key={group.key}
      onDecline={() => void decline(group.taskIds, group.key)}
      onSave={(answer) => answerGroup(group, answer)}
      onSelect={(on) => toggle(group.taskIds, on)}
      onSkip={() => void skip(group.taskIds, group.key)}
      selected={isOn(group.taskIds)}
      settling={settling}
    />
  );
  /** Cards in place, with a settled card where one just left. */
  const withSettled = <T,>(
    bucket: string,
    rows: readonly T[],
    keyOf: (row: T) => string,
    render: (row: T) => ReactNode,
  ) =>
    settled.arrange(bucket, rows.map(keyOf)).map((entry, index) => {
      if (entry.kind === "settled")
        return (
          <SettledCard
            key={`settled:${entry.key}`}
            onUndo={(undoId) => {
              settled.forget(entry.key);
              void runUndo(undoId);
            }}
            settled={entry.settled}
          />
        );
      return render(rows[entry.index] ?? rows[index]!);
    });
  const pageGroup = (group: NeedsYouPageGroup) => (
    <PageGroup
      openPages={openPages}
      busy={busy}
      group={group}
      isOn={isOn}
      key={group.key}
      onPark={(ids) => void park(ids, true)}
      onResolved={(id) => drop([id])}
      onSelect={toggle}
      onSkip={(ids) => void skip(ids)}
    />
  );
  return { writeCard, answerCard, withSettled, pageGroup };
}
