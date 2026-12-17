import { useEffect, useRef, useState } from "react";
import { waitingQuestionKey, type WaitingQuestion } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Dialog } from "@renderer/components/ui/dialog";
import type { AnswerRecipient } from "./answer-progress";
import { InlineAnswer } from "./inline-answer";
import { useJobFinderOverlayOwnership } from "../job-finder/lib/job-finder-overlay-ownership";
import { describeError } from "./task-pane";
import { reviewedAnswerError, reviewRole } from "./reviewed-answer-error";
import { companiesLine, distinctRoleLabels, plural } from "./triage-format";
import { runTriage, useUndoableAction } from "./use-triage";

type Props = {
  taskIds: number[];
  formText?: string | undefined;
  refresh: () => Promise<void>;
  onClose: () => void;
  onSaved: (recipients: AnswerRecipient[], undoId: number | null) => void;
  onUndo: ((undoId: number) => void) | undefined;
};

/** The person chooses which differently worded questions share a reply.
 * Commit only the task and application pairs displayed in this review. */
export function AnswerTogether({ taskIds, formText, refresh, onClose, onSaved, onUndo }: Props) {
  const [rows, setRows] = useState<WaitingQuestion[]>();
  const [excluded, setExcluded] = useState(new Set<string>());
  const [answer, setAnswer] = useState("");
  const [edits, setEdits] = useState(new Map<string, string>());
  const [error, setError] = useState<ReturnType<typeof reviewedAnswerError>>();
  const [focus, setFocus] = useState<{ key: string }>();
  const editor = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const undoable = useUndoableAction(refresh, onUndo);
  const close = () => {
    if (!busy) onClose();
  };
  useJobFinderOverlayOwnership({ active: true, modal: true, close });
  useEffect(() => {
    let current = true;
    setError(undefined);
    void window.nestor.needsYou.run("read_need_questions", { taskIds }).then(
      (questions) => {
        if (current) setRows(questions.filter((q) => !q.hasDraft));
      },
      (reason: unknown) => {
        if (current) setError(describeError(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [taskIds, retry]);

  useEffect(() => {
    if (focus) editor.current?.focus();
  }, [focus]);

  const chosen =
    rows?.filter((q) => !excluded.has(waitingQuestionKey(q))) ?? [];
  const shared = chosen.filter((q) => !edits.has(waitingQuestionKey(q)));
  const commonPrompt = rows?.every((q) => q.prompt === rows[0]?.prompt)
    ? rows[0]?.prompt
    : undefined;
  const lead = shared[0];
  const roleLabels = distinctRoleLabels(
    (rows ?? []).map((q) => ({
      id: q.applicationId,
      parts: [q.title, q.company, q.location],
    })),
  );
  const count = new Set(shared.map((q) => q.applicationId)).size;
  const answers = chosen.map((question) => ({
    question,
    answer: edits.get(waitingQuestionKey(question)) ?? answer,
  }));
  const edit = (key: string, value?: string) => {
    const next = new Map(edits);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    setEdits(next);
    setError(undefined);
  };
  const editSeparately = (key: string) => {
    // Keep the person's wording, even if this form offers different choices.
    edit(key, edits.get(key) ?? answer);
    setFocus({ key });
  };
  const save = async () => {
    setBusy(true);
    setError(undefined);
    const result = await undoable(
      () =>
        runTriage("answer_reviewed_questions", { answers }).catch(
          (reason: unknown) => {
            const failure = reviewedAnswerError(reason, chosen);
            const message =
              typeof failure === "string" ? failure : failure.message;
            setError(failure);
            throw new Error(message, { cause: reason });
          },
        ),
      ({ saved, queued, changed }) => {
        const keys = new Set(saved);
        const companies = chosen
          .filter((q) => keys.has(waitingQuestionKey(q)))
          .map((q) => q.company);
        return {
          title: [
            `Saved ${plural(saved.length, "answer", "answers")}.`,
            queued
              ? `${plural(queued, "application queued", "applications queued")}.`
              : "",
            changed.length ? "Changed questions stayed open." : "",
          ].filter(Boolean).join(" "),
          description: companiesLine([...new Set(companies)]),
          ...(changed.length ? { tone: "warning" as const } : {}),
        };
      },
    );
    setBusy(false);
    if (!result) return;
    const saved = new Set(result.saved);
    const roles = new Map<number, AnswerRecipient>();
    for (const q of chosen) {
      if (saved.has(waitingQuestionKey(q)))
        roles.set(q.applicationId, {
          id: q.applicationId,
          jobId: q.jobId,
          title: q.title,
          company: q.company,
        });
    }
    if (roles.size) onSaved([...roles.values()], result.undoId);
    onClose();
  };
  return (
    <Dialog
      open
      size="lg"
      title="Answer together"
      description="Only checked questions are answered. Profile and saved answers stay unchanged. Apply may send automatically, depending on your settings."
      onClose={close}
      footer={
        <div className="grid w-full gap-2">
          {error && (
            <p
              className="max-h-24 overflow-auto text-sm break-words text-danger"
              role="alert"
            >
              {typeof error === "string" ? error : error.message}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {!error && rows && rows.length > shared.length && (
              <span
                className="mr-auto text-sm text-foreground-muted"
                aria-live="polite"
              >
                {shared.length} shared · {chosen.length - shared.length}{" "}
                separate · {rows.length - chosen.length} unchecked
              </span>
            )}
            {typeof error === "object" && (
              <Button
                className="mr-auto"
                variant="outline"
                disabled={busy}
                onClick={() => editSeparately(error.key)}
              >
                Edit this answer
              </Button>
            )}
            <Button variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            {error && !rows ? (
              <Button onClick={() => setRetry((v) => v + 1)}>Retry</Button>
            ) : (
              <Button
                disabled={
                  busy ||
                  !answers.length ||
                  answers.some((a) => !a.answer.trim())
                }
                onClick={() => void save()}
              >
                Save and continue ({chosen.length})
              </Button>
            )}
          </div>
        </div>
      }
    >
      {!rows && !error && <p role="status">Checking the selected questions…</p>}
      {rows && !rows.length && (
        <p>No selected questions are still waiting without a draft.</p>
      )}
      {rows && rows.length > 0 && (
        <div className="grid gap-3">
          {formText && (
            <div className="grid gap-1">
              <p className="text-sm text-foreground-soft">Matching text from the forms</p>
              <p className="whitespace-pre-wrap break-words">{formText}</p>
            </div>
          )}
          {commonPrompt && commonPrompt !== formText && <p className="break-words">{commonPrompt}</p>}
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
      )}
    </Dialog>
  );
}
