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
export function useEmployerAnswers(text: string | null, employer = "") {
  const [rows, setRows] = useState<EmployerAnswer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const read = ++latest.current;
    if (text === null) return;
    try {
      const page = await runTriage("list_employer_answers", { text, employer });
      if (read === latest.current) {
        setRows(page.rows);
        setError(null);
      }
    } catch (reason) {
      if (read === latest.current) setError(describeError(reason));
    }
  }, [text, employer]);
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

/** Later forms may use it (in use), or the person withdrew it. */
export function splitEmployerAnswers(rows: readonly EmployerAnswer[] | null) {
  const inUse = rows?.filter((row) => row.use !== "withdrawn") ?? [];
  const withdrawn = rows?.filter((row) => row.use === "withdrawn") ?? [];
  return { inUse, withdrawn };
}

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

/** The scope as it reads mid-sentence: "every role at Rosa". */
function scopePhrase(row: EmployerAnswer, use: EmployerAnswerUse) {
  const label = scopeLabel(row, use);
  return label.charAt(0).toLowerCase() + label.slice(1);
}

type HistoryLine = { at: string | null; order: number; text: string };

/**
 * What happened to the answer, oldest first: when it was given and for
 * which role, each role's send with the answer its form record shows, every
 * other role whose form record names this answer, and each change the
 * person made. Nothing is inferred from wording or dates.
 */
export function employerAnswerHistory(row: EmployerAnswer): string[] {
  const quote = (answer: string) => `“${shown(row, answer)}”`;
  const lines: HistoryLine[] = [
    {
      at: row.answeredAt,
      order: 0,
      text: `Answered ${quote(row.originalAnswer)} ${formatDate(row.answeredAt)} for ${rolesLine(row) || row.employer}`,
    },
  ];
  for (const role of row.roles)
    if (role.sentAt)
      lines.push({
        at: role.sentAt,
        order: 1,
        text: `${role.title} sent ${formatDate(role.sentAt)}${
          role.recordedAnswer !== null
            ? ` with ${quote(role.recordedAnswer)}`
            : ""
        }`,
      });
  for (const role of row.laterRoles)
    lines.push({
      at: role.sentAt,
      order: 2,
      text: role.sentAt
        ? `Used for ${role.title}: sent ${formatDate(role.sentAt)} with ${quote(role.answer)}`
        : `Used for ${role.title}: filled ${quote(role.answer)}, not sent`,
    });
  let previous = {
    answer: row.originalAnswer,
    use: row.originalUse as EmployerAnswerUse,
  };
  for (const change of row.changes) {
    const parts: string[] = [];
    if (change.answer !== previous.answer)
      parts.push(`Changed to ${quote(change.answer)}`);
    if (change.use !== previous.use)
      parts.push(
        change.use === "withdrawn"
          ? "Withdrawn from later forms"
          : previous.use === "withdrawn"
            ? `Restored for ${scopePhrase(row, change.use)}`
            : `Later forms: ${scopePhrase(row, change.use)}`,
      );
    if (!parts.length) parts.push("Changed back to how it was given");
    lines.push({
      at: change.at,
      order: 3,
      text: `${parts.join("; ")} ${formatDate(change.at)}`,
    });
    previous = change;
  }
  // A change made before changes were kept in order: only the latest.
  if (!row.changes.length && row.editedAt)
    lines.push({
      at: row.editedAt,
      order: 3,
      text: `Changed ${formatDate(row.editedAt)}`,
    });
  // Not sent yet: undated, after everything dated.
  return lines
    .map((line, index) => ({ ...line, index }))
    .sort(
      (a, b) =>
        (a.at === null ? 1 : 0) - (b.at === null ? 1 : 0) ||
        (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : 0) ||
        a.order - b.order ||
        a.index - b.index,
    )
    .map((line) => line.text);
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
  const { inUse, withdrawn } = splitEmployerAnswers(rows);
  const item = (row: EmployerAnswer) => (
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
          <span className="break-words text-sm font-medium">{row.prompt}</span>
          <span
            className={
              row.use === "withdrawn"
                ? "break-words text-sm text-foreground-muted line-through"
                : "break-words text-sm text-foreground-soft"
            }
          >
            {shown(row, row.answer)}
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
      <ul
        aria-label={`History of ${row.prompt}`}
        className="grid gap-0.5 text-(length:--text-small) text-foreground-muted"
        data-employer-answer-history
      >
        {employerAnswerHistory(row).map((line, index) => (
          <li className="break-words" key={index}>
            {line}
          </li>
        ))}
      </ul>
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
                    : change.use && change.use !== row.use && !change.answer
                      ? `Later forms: ${scopePhrase(row, change.use)}.`
                      : "Saved for later forms.",
            );
            if (result) setOpenId(null);
          }}
          row={row}
        />
      ) : null}
    </li>
  );
  return (
    <section
      aria-label="Kept for one employer"
      className="grid gap-4"
      data-employer-answers
    >
      <div className="grid gap-1">
        <Heading className="font-medium">
          Kept for one employer{" "}
          <span className="text-foreground-muted" data-employer-answers-count>
            {rows === null ? "–" : inUse.length.toLocaleString()}
            {withdrawn.length
              ? ` · ${withdrawn.length.toLocaleString()} withdrawn`
              : ""}
          </span>
        </Heading>
        <p className="text-(length:--text-small) text-foreground-soft">
          Answers you gave for one company or role. Apply uses each only where
          it says, never at another company. Changes apply to later forms; sent
          applications keep the answer they went with. Other roles are listed
          when their form record names the answer.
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
        <>
          {inUse.length ? (
            <ul
              aria-label="Answers kept for one employer"
              className="grid gap-3"
            >
              {inUse.map(item)}
            </ul>
          ) : (
            <p className="text-sm text-foreground-soft">
              No later form uses any of them: each is withdrawn.
            </p>
          )}
          {withdrawn.length ? (
            <div className="grid gap-2">
              <Heading className="text-sm font-medium text-foreground-soft">
                Withdrawn{" "}
                <span className="text-foreground-muted">
                  {withdrawn.length.toLocaleString()}
                </span>
              </Heading>
              <p className="text-(length:--text-small) text-foreground-soft">
                No later form uses these. Kept so you can see what was sent, or
                restore one.
              </p>
              <ul aria-label="Withdrawn answers" className="grid gap-3">
                {withdrawn.map(item)}
              </ul>
            </div>
          ) : null}
        </>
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
          className="h-8 min-w-0 max-w-full rounded-(--radius-field) border border-(--field-border) bg-(--field) px-2 text-foreground"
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
