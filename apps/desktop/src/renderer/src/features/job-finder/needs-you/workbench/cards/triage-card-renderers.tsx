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

import { WriteCard } from "../../answers/role-answers/write-card";
import { AnswerCardHeading } from "../../answers/fields/answer-card-heading";
import { AnswerCardInput } from "../../answers/fields/answer-card-input";
import type { AnswerCardProps } from "../../answers/fields/answer-card-props";
import { AnswerCardScope } from "../../answers/fields/answer-card-scope";
import { CARD_CLASS, holdWhileSettling } from "./triage-card-frame";
import { useAnswerCardDraft } from "../../answers/fields/use-answer-card-draft";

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

/** One click on a short choice saves it: there is nothing else to decide. */
function AnswerCard(props: AnswerCardProps) {
  const card = useAnswerCardDraft({ props });
  const { draft, value, prompt, instant, group, save } = card;
  return (
    <article
      aria-label={prompt}
      className={CARD_CLASS}
      data-answer-group={group.key}
      data-card-key={group.key}
      onBlur={draft.persist}
      onClickCapture={holdWhileSettling(props.settling)}
      // A one-click choice takes focus on its card, never on a chip: a
      // second Enter must not answer the next question by itself.
      ref={instant ? props.inputRef : undefined}
      tabIndex={instant ? -1 : undefined}
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          instant
        )
          return;
        const target = event.target as HTMLElement;
        // Only the answer itself saves on Enter; the Profile field picker
        // and the scope pills keep their own keys.
        if (!target.closest("[data-inline-answer]")) return;
        if (!["INPUT", "SELECT"].includes(target.tagName)) return;
        if (target.getAttribute("role") === "checkbox") return;
        event.preventDefault();
        save(value);
      }}
    >
      <AnswerCardHeading props={props} card={card} />
      <AnswerCardInput props={props} card={card} />
      <AnswerCardScope props={props} card={card} />
      {draft.status}
    </article>
  );
}
