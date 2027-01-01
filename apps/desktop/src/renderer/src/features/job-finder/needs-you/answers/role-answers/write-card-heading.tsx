import type { NeedsYouTask, NeedsYouTriageItem } from "@nestor/contracts";
import { plainText } from "../../../shared/notices/handoff-text";
import {
  companiesLine,
  eligibilityScopeLine,
} from "../../../shared/triage-format";
import { PriorDecisions } from "../../profile-answers/prior-decisions";
import { QuestionVersions } from "../../profile-answers/question-versions";
import { StillNeeds } from "../../workbench/cards/triage-card-exits";
import { SelectBox } from "../../workbench/cards/triage-card-frame";
import type { useRolePicker } from "./use-role-picker";
import type { useWriteCardDraft } from "./use-write-card-draft";
import type { WriteCardProps } from "./write-card-props";

export function WriteCardHeading({
  props,
  card,
}: {
  props: Pick<
    WriteCardProps,
    "busy" | "item" | "onSelect" | "relatedReview" | "selected"
  >;
  card: Pick<
    ReturnType<typeof useWriteCardDraft>,
    | "prompt"
    | "onlyRole"
    | "conflict"
    | "confirmation"
    | "task"
    | "value"
    | "onPage"
    | "working"
    | "draft"
    | "setPrefilled"
    | "roles"
    | "stillNeeds"
  >;
}) {
  const {
    prompt,
    onlyRole,
    conflict,
    confirmation,
    task,
    value,
    onPage,
    working,
    draft,
    setPrefilled,
    roles,
    stillNeeds,
  } = card;
  return (
    <>
      <div className="flex min-w-0 items-start gap-3">
        <SelectBox
          checked={props.selected}
          label={prompt}
          onChange={props.onSelect}
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <h3 className="whitespace-pre-wrap break-words font-medium [overflow-wrap:anywhere]">
            {onlyRole
              ? [onlyRole.company, onlyRole.title].filter(Boolean).join(" · ")
              : prompt}
          </h3>
          {onlyRole && conflict ? (
            <div className="grid gap-1 break-words [overflow-wrap:anywhere]">
              <p>{plainText(conflict.requirement)}</p>
              {conflict.applicantFact ? (
                <p className="text-foreground-soft">
                  Your profile · {plainText(conflict.applicantFact)}
                </p>
              ) : null}
            </div>
          ) : onlyRole ? (
            <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {prompt}
            </p>
          ) : null}
          {confirmation ? (
            <p className="text-(length:--text-small) text-foreground-soft">
              {eligibilityScopeLine(task)}
            </p>
          ) : null}
          {props.item.applications.length > 1 && props.item.companies.length ? (
            <p className="text-(length:--text-small) text-foreground-soft">
              {companiesLine(props.item.companies)}
              {props.item.closed ? " · Posting closed" : ""}
            </p>
          ) : null}
          {props.item.rechecking ? (
            <p
              className="text-(length:--text-small) text-foreground-soft"
              data-rechecking
            >
              Rechecking with your saved answers before asking you
            </p>
          ) : null}
          {!value.trim() && props.relatedReview}
          {!confirmation && !onPage ? (
            <PriorDecisions
              decisions={props.item.priorDecisions}
              disabled={props.busy || !!working || draft.saving}
              onUse={(answer) => {
                setPrefilled(true);
                draft.change(answer, false, roles.ids, null);
              }}
              question={task}
            />
          ) : null}
          <QuestionVersions
            item={props.item}
            task={task}
            recipients={roles.ids.length ? roles.ids : undefined}
            answer={value}
          />
          <StillNeeds lines={stillNeeds} />
        </div>
      </div>
      {onlyRole && roles.ids.length === 1 ? null : roles.picker}
      <EmployerRetentionNote
        {...{ confirmation, onPage, task, roles, item: props.item }}
      />
    </>
  );
}

function EmployerRetentionNote({
  confirmation,
  onPage,
  task,
  roles,
  item,
}: {
  confirmation: boolean;
  onPage: boolean;
  task: NeedsYouTask;
  roles: ReturnType<typeof useRolePicker>;
  item: NeedsYouTriageItem;
}) {
  return !confirmation &&
    !onPage &&
    task.kind === "question" &&
    !task.answerScope &&
    !task.factKey &&
    !task.profileTarget &&
    roles.ids.length ? (
    <p
      className="text-(length:--text-small) text-foreground-soft"
      data-kept-with-employer
    >
      Also kept in your Profile as asked by{" "}
      {item.applications.find((role) => roles.ids.includes(role.id))?.company ||
        "this employer"}
      . Other applications use it only where it is equally true.
    </p>
  ) : null;
}
