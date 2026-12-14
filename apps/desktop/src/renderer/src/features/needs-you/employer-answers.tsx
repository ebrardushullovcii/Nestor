import { useCallback, useEffect, useRef, useState } from "react";
import {
  parseMultiChoiceAnswer,
  type EmployerAnswer,
  type EmployerAnswerUse,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { formatDate } from "@renderer/features/job-finder/lib/format-date";
import { AnswerField } from "./answer-field";
import { onApplicationChanges } from "./application-changes";
import { describeError } from "./task-pane";
import { runTriage, useUndoableAction } from "./use-triage";

/**
 * Answers kept to one employer or role, filtered like the list beside them.
 * Null text reads nothing (a view that does not show them).
 */
export function useEmployerAnswers(text: string | null) {
  const [rows, setRows] = useState<EmployerAnswer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    if (text === null) return;
    try {
      const page = await runTriage("list_employer_answers", { text });
      if (read === latest.current) {
        setRows(page.rows);
        setError(null);
      }
    } catch (reason) {
      if (read === latest.current) setError(describeError(reason));
    }
  }, [text]);
  useEffect(() => {
    if (text === null) return;
    void refresh();
    const unsubscribe = onApplicationChanges(refresh, () => latest.current++, [
      "saved_answers",
    ]);
    return () => {
      latest.current++;
      unsubscribe();
    };
  }, [refresh, text]);
  return { rows, error, refresh };
}
type EmployerAnswers = ReturnType<typeof useEmployerAnswers>;

function shown(row: Pick<EmployerAnswer, "input" | "options">, answer: string) {
  if (row.input !== "multi_choice") return answer;
  return parseMultiChoiceAnswer(answer, row.options)?.join(", ") ?? answer;
}

function rolesLine(row: EmployerAnswer) {
  return [...new Set(row.roles.map((role) => role.title))].join("; ");
}

function scopeLabel(row: EmployerAnswer, use: EmployerAnswerUse) {
  return use === "employer"
    ? `Every role at ${row.employer}`
    : use === "role"
      ? `Only ${rolesLine(row) || "the role it was given for"}`
      : "Withdrawn";
}

/**
 * Where it came from and what happened to it: the role and date it was given
 * for, each send, and the person's later change, with the answer as given.
 */
function history(row: EmployerAnswer) {
  const sent = row.roles.filter((role) => role.sentAt);
  return [
    `Answered ${formatDate(row.answeredAt)} for ${rolesLine(row) || row.employer}`,
    ...sent.map((role) =>
      sent.length > 1
        ? `${role.title} sent ${formatDate(role.sentAt)}`
        : `Sent ${formatDate(role.sentAt)}`,
    ),
    ...(row.editedAt
      ? [
          `Changed ${formatDate(row.editedAt)}${
            row.answer !== row.originalAnswer
              ? `; given${sent.length ? " and sent" : ""} as “${shown(row, row.originalAnswer)}”`
              : ""
          }`,
        ]
      : []),
  ].join(" · ");
}

/**
 * Answers the person kept to one employer or role. Apply reuses them only
 * where their scope says; a change here applies to later forms, and every
 * application already sent keeps the answer it went with.
 */
export function EmployerAnswersSection(props: {
  answers: EmployerAnswers;
  filtered: boolean;
  headingLevel?: 2 | 3;
}) {
  const { rows, error, refresh } = props.answers;
  const undoable = useUndoableAction(refresh);
  const [openId, setOpenId] = useState<number | null>(null);
  const Heading = props.headingLevel === 2 ? "h2" : "h3";
  return (
    <section
      aria-label="Kept for one employer"
      className="grid gap-4"
      data-employer-answers
    >
      <div className="grid gap-1">
        <Heading className="font-medium">
          Kept for one employer{" "}
          <span className="text-foreground-muted">
            {rows === null ? "–" : rows.length.toLocaleString()}
          </span>
        </Heading>
        <p className="text-(length:--text-small) text-foreground-soft">
          Answers you gave for one company or role. Apply uses each only where
          it says, never at another company. Changes apply to later forms; sent
          applications keep the answer they went with.
        </p>
      </div>
      {error ? (
        <p className="text-sm text-(--warning-text)" role="alert">
          {error}
        </p>
      ) : rows === null ? (
        <p className="text-sm text-foreground-soft" role="status">
          Loading answers kept for one employer…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-foreground-soft">
          {props.filtered
            ? "No answer kept for one employer matches."
            : "None yet. Answers you keep to one company or role appear here."}
        </p>
      ) : (
        <ul aria-label="Answers kept for one employer" className="grid gap-3">
          {rows.map((row) => (
            <li
              className="grid gap-3 rounded-(--radius-panel) border border-(--surface-panel-border) px-4 py-3"
              data-employer-answer={row.taskId}
              data-employer-answer-use={row.use}
              key={row.taskId}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <button
                  aria-expanded={openId === row.taskId}
                  className="grid min-w-0 flex-1 basis-64 gap-0.5 text-left outline-none focus-ring"
                  onClick={() =>
                    setOpenId((id) => (id === row.taskId ? null : row.taskId))
                  }
                  type="button"
                >
                  <span className="break-words text-sm font-medium">
                    {row.prompt}
                  </span>
                  <span
                    className={
                      row.use === "withdrawn"
                        ? "break-words text-sm text-foreground-muted line-through"
                        : "break-words text-sm text-foreground-soft"
                    }
                  >
                    {shown(row, row.answer)}
                  </span>
                  <span className="break-words text-(length:--text-small) text-foreground-muted">
                    {history(row)}
                  </span>
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-(--surface-panel-border) px-2.5 py-0.5 text-(length:--text-small) text-foreground-soft">
                    {row.employer}
                  </span>
                  <span
                    className="rounded-full border border-(--surface-panel-border) px-2.5 py-0.5 text-(length:--text-small) text-foreground-soft"
                    data-employer-answer-scope
                  >
                    {scopeLabel(row, row.use)}
                  </span>
                </div>
              </div>
              {openId === row.taskId ? (
                <EmployerAnswerEditor
                  key={`${row.taskId}:${row.answer}:${row.use}`}
                  onSave={async (change) => {
                    const result = await undoable(
                      () =>
                        runTriage("change_employer_answer", {
                          taskId: row.taskId,
                          ...change,
                        }),
                      ({ changed }) =>
                        !changed
                          ? "Nothing changed."
                          : change.use === "withdrawn"
                            ? "Withdrawn from later forms."
                            : change.use &&
                                change.use !== row.use &&
                                !change.answer
                              ? `Later forms: ${scopeLabel(row, change.use).toLowerCase()}.`
                              : "Saved for later forms.",
                    );
                    if (result) setOpenId(null);
                  }}
                  row={row}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function EmployerAnswerEditor(props: {
  row: EmployerAnswer;
  onSave: (change: {
    answer?: string;
    use?: EmployerAnswerUse;
  }) => Promise<void>;
}) {
  const { row } = props;
  const [answer, setAnswer] = useState(row.answer);
  const [use, setUse] = useState<EmployerAnswerUse>(row.use);
  const [busy, setBusy] = useState(false);
  const uses: EmployerAnswerUse[] = ["employer", "role", "withdrawn"];
  const change = {
    ...(answer.trim() && answer.trim() !== row.answer
      ? { answer: answer.trim() }
      : {}),
    ...(use !== row.use ? { use } : {}),
  };
  const save = (value: typeof change) => {
    setBusy(true);
    void props.onSave(value).finally(() => setBusy(false));
  };
  return (
    <div
      className="grid gap-4 border-t border-(--surface-panel-border) pt-3"
      data-employer-answer-editor
    >
      <AnswerField
        disabled={busy || use === "withdrawn"}
        labelHidden
        onChange={setAnswer}
        question={row}
        value={answer}
      />
      <label className="grid gap-1 text-(length:--text-small) text-foreground-soft">
        Later forms use it for
        <select
          className="h-9 min-w-0 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-2 text-foreground"
          disabled={busy}
          onChange={(event) => setUse(event.target.value as EmployerAnswerUse)}
          value={use}
        >
          {uses.map((option) => (
            <option key={option} value={option}>
              {option === "withdrawn"
                ? "No later form (withdraw it)"
                : scopeLabel(row, option)}
              {option === row.originalUse ? " (as answered)" : ""}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs text-foreground-muted">
        {row.siteOrigin ? `Asked on ${hostOf(row.siteOrigin)}. ` : ""}
        Sent applications keep the answer they went with.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy || !Object.keys(change).length}
          onClick={() => save(change)}
          size="sm"
        >
          Save
        </Button>
        {row.use !== "withdrawn" ? (
          <Button
            disabled={busy}
            onClick={() => save({ use: "withdrawn" })}
            size="sm"
            variant="outline"
          >
            Withdraw
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function hostOf(origin: string) {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}
