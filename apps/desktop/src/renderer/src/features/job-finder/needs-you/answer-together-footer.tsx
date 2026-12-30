import type { WaitingQuestion } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import type { Dispatch, SetStateAction } from "react";

export function AnswerTogetherFooter({
  error,
  rows,
  shared,
  chosen,
  busy,
  editSeparately,
  onClose,
  setRetry,
  answers,
  save,
}: {
  error: string | { key: string; message: string } | undefined;
  rows: WaitingQuestion[] | undefined;
  shared: WaitingQuestion[];
  chosen: WaitingQuestion[];
  busy: boolean;
  editSeparately: (key: string) => void;
  onClose: () => void;
  setRetry: Dispatch<SetStateAction<number>>;
  answers: { question: WaitingQuestion; answer: string }[];
  save: () => Promise<void>;
}) {
  return (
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
            {shared.length} shared · {chosen.length - shared.length} separate ·{" "}
            {rows.length - chosen.length} unchecked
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
              busy || !answers.length || answers.some((a) => !a.answer.trim())
            }
            onClick={() => void save()}
          >
            Save and continue ({chosen.length})
          </Button>
        )}
      </div>
    </div>
  );
}
