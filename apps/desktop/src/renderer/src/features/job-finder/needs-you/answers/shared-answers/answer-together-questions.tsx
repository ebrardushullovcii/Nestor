import type { WaitingQuestion } from "@nestor/contracts";
import { waitingQuestionKey } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { plural } from "../../../shared/triage-format";
import { InlineAnswer } from "../fields/inline-answer";
import { reviewRole } from "../reviewed-answer-error";

type TogetherQuestionsProps = {
  formText: string | undefined;
  commonPrompt: string | undefined;
  lead: WaitingQuestion | undefined;
  count: number;
  answer: string;
  setAnswer: Dispatch<SetStateAction<string>>;
  setError: Dispatch<
    SetStateAction<string | { key: string; message: string } | undefined>
  >;
  busy: boolean;
  rows: WaitingQuestion[];
  roleLabels: Map<number, string>;
  edits: Map<string, string>;
  excluded: Set<string>;
  setExcluded: Dispatch<SetStateAction<Set<string>>>;
  editSeparately: (key: string) => void;
  edit: (key: string, value?: string) => void;
  focus: { key: string } | undefined;
  editor: RefObject<HTMLElement | null>;
};

export function AnswerTogetherQuestions({
  formText,
  commonPrompt,
  lead,
  count,
  answer,
  setAnswer,
  setError,
  busy,
  rows,
  roleLabels,
  edits,
  excluded,
  setExcluded,
  editSeparately,
  edit,
  focus,
  editor,
}: TogetherQuestionsProps) {
  return (
    <div className="grid gap-3">
      {formText && (
        <div className="grid gap-1">
          <p className="text-sm text-foreground-soft">
            Matching text from the forms
          </p>
          <p className="whitespace-pre-wrap break-words">{formText}</p>
        </div>
      )}
      {commonPrompt && commonPrompt !== formText && (
        <p className="break-words">{commonPrompt}</p>
      )}
      {lead && (
        <>
          <h3 className="font-medium">
            {count === 1
              ? "Answer for 1 application"
              : `Shared answer for ${plural(count, "application", "applications")}`}
          </h3>
          <InlineAnswer
            question={{ ...lead, prompt: "Shared answer" }}
            long="expand"
            review
            value={answer}
            onChange={(value) => {
              setAnswer(value);
              setError(undefined);
            }}
            disabled={busy}
          />
        </>
      )}
      {rows.map((q) => {
        const key = waitingQuestionKey(q);
        const role = roleLabels.get(q.applicationId) ?? reviewRole(q);
        const separate = edits.get(key);
        const selected = !excluded.has(key);
        const editLabel =
          separate === undefined ? "Edit separately" : "Use shared answer";
        return (
          <div
            key={key}
            className="grid min-w-0 gap-2 border-t border-(--surface-panel-border) pt-3 text-sm"
          >
            <div className="flex flex-wrap items-start gap-2">
              <label className="flex min-w-0 flex-1 basis-56 cursor-pointer items-start gap-3">
                <Checkbox
                  className="translate-y-0.5"
                  checked={selected}
                  aria-label={role}
                  disabled={busy}
                  onCheckedChange={(on) => {
                    const next = new Set(excluded);
                    if (on) next.delete(key);
                    else next.add(key);
                    setExcluded(next);
                    setError(undefined);
                  }}
                />
                <span className="grid min-w-0 flex-1 gap-1 break-words">
                  <span className="text-foreground-muted">{role}</span>
                  {[...new Set([q.prompt, ...q.fieldPrompts])]
                    .filter((p) => p !== commonPrompt)
                    .map((p) => (
                      <span key={p}>{p}</span>
                    ))}
                  {separate === undefined &&
                    lead &&
                    q.options.length > 0 &&
                    (q.input !== lead.input ||
                      JSON.stringify(q.options) !==
                        JSON.stringify(lead.options)) && (
                      <span className="text-xs text-foreground-soft">
                        {q.options.join(" · ")}
                      </span>
                    )}
                </span>
              </label>
              {selected && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`${editLabel} for ${role}`}
                  onClick={() =>
                    separate === undefined ? editSeparately(key) : edit(key)
                  }
                >
                  {editLabel}
                </Button>
              )}
            </div>
            {selected && separate !== undefined && (
              <div className="ml-7 grid gap-1">
                <InlineAnswer
                  ref={focus?.key === key ? editor : undefined}
                  question={{ ...q, prompt: `${q.prompt} — ${role}` }}
                  long="expand"
                  review
                  value={separate}
                  onChange={(value) => edit(key, value)}
                  disabled={busy}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
