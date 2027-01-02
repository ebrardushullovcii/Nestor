import type { SavedFormAnswer } from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { useListDetailRegionId } from "../../lists";
import { plural } from "../../shared/triage-format";
import { AnswerField } from "../answers/fields/answer-field";
import { OptionFallbackField } from "../answers/fields/option-fallback-field";
import { SavedAnswerActions } from "./saved-answer-actions";
import { describeError } from "../task/task-answer-copy";

export function savedAnswerOptions(options: readonly string[]) {
  return options.length
    ? `${plural(options.length, "option", "options")} (${options.join(", ")})`
    : "";
}

export function SavedAnswerPane(props: {
  id: number;
  onEditing: (editing: boolean) => void;
  onSaved: (message: string) => void;
  onForget: (ids: number[]) => Promise<void>;
  onMissing?: (id: number) => void;
}) {
  const detailId = useListDetailRegionId();
  const [value, setValue] = useState<SavedFormAnswer | null>(null);
  const onMissing = useRef(props.onMissing);
  onMissing.current = props.onMissing;
  const [answer, setAnswer] = useState("");
  const [fallback, setFallback] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void window.nestor.needsYou
      .run("get_form_answer", { id: props.id })
      .then((value) => {
        if (live) {
          if (!value) onMissing.current?.(props.id);
          setValue(value);
          setAnswer(value?.answer ?? "");
          setFallback(value?.optionFallback?.fallback ?? null);
          setLoaded(true);
        }
      })
      .catch((reason) => {
        if (live) {
          setError(describeError(reason));
          setLoaded(true);
        }
      });
    return () => {
      live = false;
    };
  }, [props.id]);
  // The chat can change this answer while it is open. Show the change, so a
  // later Save never puts the old answer back; typing in progress is kept.
  const edited = useRef(false);
  edited.current =
    value !== null &&
    (answer !== value.answer ||
      fallback !== (value.optionFallback?.fallback ?? null));
  useEffect(() => {
    let live = true;
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (change.cause !== "saved_answers") return;
      void window.nestor.needsYou
        .run("get_form_answer", { id: props.id })
        .then((next) => {
          if (!live || !next) return;
          if (!edited.current) {
            setAnswer(next.answer);
            setFallback(next.optionFallback?.fallback ?? null);
          }
          setValue(next);
        })
        .catch(() => undefined);
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [props.id]);
  return (
    <section
      id={detailId}
      aria-label="Saved answer"
      data-needs-detail-id={value?.id}
      className="surface-panel-shell min-h-0 overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) p-5"
    >
      {!loaded ? (
        <p>Loading answer…</p>
      ) : !value ? (
        <p>This answer has been forgotten.</p>
      ) : (
        <div className="grid gap-5">
          <p className="text-sm text-foreground-soft">
            {[value.scope.country, value.scope.siteOrigin]
              .filter(Boolean)
              .join(" · ") || "Used wherever the same question appears."}
          </p>
          {value.needsConfirmation ? (
            <p className="text-sm">
              Review this suggested answer before it is reused.
            </p>
          ) : null}
          {value.input === "file" ? (
            <>
              <h2>{value.prompt}</h2>
              <p className="break-words text-sm">
                {value.answer.replace(/ \(saved file .*\)\.$/u, "")}
              </p>
            </>
          ) : (
            <AnswerField
              question={value}
              value={answer}
              onChange={(next) => {
                setAnswer(next);
                props.onEditing(true);
              }}
              disabled={busy}
            />
          )}
          <p className="text-xs text-foreground-muted">
            Changes are used the next time a form is filled. Submitted
            applications keep their original answers.
          </p>
          {value.input !== "file" && value.input !== "multi_choice" ? (
            <OptionFallbackField
              answer={answer}
              value={fallback}
              disabled={busy}
              onChange={(next) => {
                setFallback(next);
                props.onEditing(true);
              }}
            />
          ) : null}
          <SavedAnswerActions
            value={value}
            busy={busy}
            answer={answer}
            fallback={fallback}
            setBusy={setBusy}
            setError={setError}
            props={props}
          />
        </div>
      )}
      {error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
