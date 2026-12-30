import type { EmployerAnswer, EmployerAnswerUse } from "@nestor/contracts";
import type { Dispatch, JSX, SetStateAction } from "react";
import type { useUndoableAction } from "./use-triage";
import { runTriage } from "./use-triage";

export function employerAnswerRowRenderer({
  openId,
  setOpenId,
  shown,
  scopeLabel,
  employerAnswerHistory,
  EmployerAnswerEditor,
  undoable,
  scopePhrase,
}: {
  openId: number | null;
  setOpenId: Dispatch<SetStateAction<number | null>>;
  shown: (
    row: Pick<EmployerAnswer, "input" | "options">,
    answer: string,
  ) => string;
  scopeLabel: (row: EmployerAnswer, use: EmployerAnswerUse) => string;
  employerAnswerHistory: (row: EmployerAnswer) => string[];
  EmployerAnswerEditor: (props: {
    row: EmployerAnswer;
    onSave: (change: {
      answer?: string;
      use?: EmployerAnswerUse;
    }) => Promise<void>;
  }) => JSX.Element;
  undoable: ReturnType<typeof useUndoableAction>;
  scopePhrase: (row: EmployerAnswer, use: EmployerAnswerUse) => string;
}) {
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
  return { item };
}
