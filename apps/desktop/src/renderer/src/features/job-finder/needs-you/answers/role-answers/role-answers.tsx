import type { WaitingQuestion } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Disclosure } from "@renderer/components/ui/disclosure";
import type { Ref } from "react";
import { useImperativeHandle, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { plainText } from "../../../shared/notices/handoff-text";
import {
  briefText,
  distinctRoleLabels,
  itemDetailsRoute,
  plural,
  STEP_TITLE,
} from "../../../shared/triage-format";
import type { AnswerFollowUp } from "../../progress/answer-progress";
import { InlineAnswer } from "../fields/inline-answer";
import { OtherRecipients } from "../../browser-steps/other-recipients";
import { roleAnswerActions } from "./role-answer-actions";
import { RoleAnswerFields } from "./role-answer-fields";
import { CARD_CLASS } from "../../workbench/cards/triage-card-frame";
import { useUndoableAction } from "../../workbench/use-triage";
import { useWorkbenchDraft } from "../../workbench/cards/use-workbench-draft";
import type { Field, Role } from "../../list/rows/waiting-roles";

import type { Flush } from "../../list/rows/waiting-roles";

function AnswerField({
  field,
  disabled,
  onChange,
  chosen,
  onRecipients,
  remember,
  onRemember,
  saveRef,
}: {
  field: Field;
  disabled: boolean;
  onChange: (answer: string) => void;
  chosen: WaitingQuestion[];
  onRecipients: (rows: WaitingQuestion[]) => void;
  remember: boolean;
  onRemember: (checked: boolean) => void;
  saveRef: Ref<Flush>;
}) {
  const { question: q } = field;
  const draft = useWorkbenchDraft(q.taskId, field.draft, [q.taskId]);
  const others = [
    ...distinctRoleLabels(
      field.linked
        .filter((row) => row.applicationId !== q.applicationId)
        .map((row) => ({
          id: row.applicationId,
          parts: [row.company, row.title],
        })),
    ).values(),
  ];
  useImperativeHandle(saveRef, () => draft.flushRevision);
  const change = (value: string) => {
    draft.change(value, false, [q.applicationId], null);
    if (!value.trim()) {
      onRecipients([]);
      onRemember(false);
    }
    onChange(value);
  };
  return (
    <div className="grid min-w-0 gap-1.5 scroll-mb-20" onBlur={draft.persist}>
      <div className="flex items-start justify-between gap-2">
        <p className="break-words text-sm font-medium">{plainText(q.prompt)}</p>
        {draft.saved ? (
          <span
            className="ml-auto whitespace-nowrap text-xs text-foreground-soft"
            data-workbench-draft
          >
            Draft saved
          </span>
        ) : null}
        {draft.value ? (
          <button
            type="button"
            aria-label={`Clear ${q.prompt}`}
            disabled={disabled}
            className="text-sm text-foreground-soft underline"
            onClick={() => change("")}
          >
            Clear
          </button>
        ) : null}
      </div>
      {q.fieldPrompts
        .filter((text) => text !== q.prompt)
        .map((text) => (
          <p className="break-words text-sm text-foreground-soft" key={text}>
            {plainText(text)}
          </p>
        ))}
      {q.scope.country ? (
        <p className="text-sm text-foreground-soft">{q.scope.country}</p>
      ) : null}
      {q.askReason?.detail &&
      q.askReason.detail !== q.prompt &&
      !q.fieldPrompts.includes(q.askReason.detail) ? (
        <Disclosure summary="Why Nestor asked" summaryClassName="-ml-2">
          <p className="break-words text-sm text-foreground-soft">
            {plainText(q.askReason.detail)}
          </p>
        </Disclosure>
      ) : null}
      {!draft.value.trim() && others.length ? (
        <p
          className="break-words text-sm text-foreground-soft"
          data-shared-question={q.taskId}
        >
          {`Also waiting on this: ${others.join("; ")}. After you answer, you can choose them too.`}
        </p>
      ) : null}
      <InlineAnswer
        long="expand"
        question={q}
        value={draft.value}
        onChange={change}
        disabled={disabled}
      />
      {field.rememberCountry !== null ? (
        <label className="flex items-center gap-2 text-sm text-foreground-soft">
          <Checkbox
            aria-label={`Remember for matching questions: ${q.prompt}`}
            checked={remember}
            onCheckedChange={(checked) => onRemember(checked === true)}
            disabled={disabled}
          />
          Remember for matching questions
          {field.rememberCountry ? ` in ${field.rememberCountry}` : ""}
        </label>
      ) : null}
      {draft.saved ? null : draft.status}
      {draft.value.trim() && field.linked.length > 1 ? (
        <OtherRecipients
          question={q}
          others={field.linked.filter(
            (row) => row.applicationId !== q.applicationId,
          )}
          disabled={disabled}
          chosen={chosen}
          onChange={onRecipients}
        />
      ) : null}
    </div>
  );
}

export function RoleAnswers({
  role,
  back,
  followUp,
  refresh,
}: {
  followUp: AnswerFollowUp;
  refresh: () => Promise<void>;
  role: Role;
  back: () => void;
}) {
  // Keep the wording the person actually saw. The store compares this
  // snapshot with the live application again in the answer transaction.
  const [shown] = useState(role);
  const [values, setValues] = useState(
    () =>
      new Map(
        shown.fields.map((f) => [f.question.taskId, f.draft?.answer ?? ""]),
      ),
  );
  const flushes = useRef(new Map<number, Flush>());
  // Explicit additional destinations belong to this review only. Reloading a
  // private draft must never turn it into a shared answer.
  const [remembered, setRemembered] = useState(new Set<number>());
  const [destinations, setDestinations] = useState(
    new Map<number, WaitingQuestion[]>(),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const undoable = useUndoableAction(refresh, followUp.onUndo);
  const { submit, complete, roleCount, leave, save } = roleAnswerActions({
    shown,
    values,
    destinations,
    flushes,
    setBusy,
    back,
    setError,
    busy,
    remembered,
    undoable,
    followUp,
  });
  return (
    <section
      aria-label="Application steps"
      data-application-steps={shown.id}
      className={CARD_CLASS}
    >
      <header className="flex flex-wrap items-center gap-3">
        <Button
          size="sm"
          variant="soft"
          disabled={busy}
          onClick={() => void leave()}
        >
          All applications
        </Button>
        <div className="min-w-0 flex-[1_1_15rem]">
          <h2 className="break-words text-base font-semibold">
            {[shown.company, shown.title].filter(Boolean).join(" · ")}
          </h2>
          {shown.location ? (
            <p className="text-sm text-foreground-soft">{shown.location}</p>
          ) : null}
        </div>
        <Link
          className="text-sm underline"
          to={`/job-finder/applications?jobId=${shown.jobId}`}
        >
          View application
        </Link>
      </header>
      {shown.fields.length ? (
        <p className="text-sm">
          Answers go to the roles you select.
          {shown.fields.some((f) => !f.held && f.rememberCountry !== null)
            ? " Remembered answers can also help with other waiting and future applications."
            : ""}
        </p>
      ) : null}
      <RoleAnswerFields
        shown={shown}
        AnswerField={AnswerField}
        busy={busy}
        remembered={remembered}
        setRemembered={setRemembered}
        destinations={destinations}
        setDestinations={setDestinations}
        flushes={flushes}
        setValues={setValues}
      />
      {shown.steps.length ? (
        <div className="grid gap-2 text-sm">
          {shown.steps.map(({ task }) => (
            <Link
              className="break-words underline"
              to={itemDetailsRoute(task.id, shown.id)}
              key={task.id}
              title={plainText(task.prompt) || undefined}
            >
              {task.parkedAt ? "Parked · " : ""}
              {briefText(task.prompt) || STEP_TITLE[task.kind]}
            </Link>
          ))}
        </div>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      {shown.fields.some((f) => !f.held) ? (
        <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t border-(--surface-panel-border) bg-(--surface-panel-shell) py-3">
          <span className="text-sm text-foreground-soft">
            {submit.length} of {shown.fields.length} answered
          </span>
          <Button disabled={busy || !submit.length} onClick={() => void save()}>
            {busy
              ? "Saving…"
              : `Save ${plural(submit.length, "answer", "answers")}${roleCount > 1 ? " for " + roleCount + " roles" : ""}${complete ? " and continue" : ""}`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
