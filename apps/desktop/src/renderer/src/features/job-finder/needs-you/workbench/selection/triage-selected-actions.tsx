import { Button } from "@renderer/components/ui/button";
import type { Dispatch, SetStateAction } from "react";
import { plural } from "../../../shared/triage-format";
import type { OlderAction } from "../../list/rows/older-waiting";
import type { TriageUnit } from "../cards/triage-card-order";

export function TriageSelectedActions({
  chosen,
  archivable,
  selectedQuestions,
  busy,
  bulkAction,
  selectedQuestionUnits,
  canAnswerTogether,
  setTogether,
  questions,
  skip,
  park,
  archive,
  setSelected,
}: {
  chosen: number[];
  archivable: number[];
  selectedQuestions: number[];
  busy: boolean;
  bulkAction: (
    action: OlderAction,
    ids: readonly number[],
  ) => Promise<{ label: string; undoId: number | null } | null>;
  selectedQuestionUnits: TriageUnit[];
  canAnswerTogether: boolean;
  setTogether: Dispatch<
    SetStateAction<{ taskIds: number[]; formText?: string } | undefined>
  >;
  questions: number[];
  skip: (ids: readonly number[], card?: string) => Promise<boolean>;
  park: (ids: readonly number[], parked: boolean) => Promise<boolean>;
  archive: (ids: readonly number[]) => Promise<boolean>;
  setSelected: Dispatch<SetStateAction<ReadonlySet<number>>>;
}) {
  return chosen.length || archivable.length ? (
    <div className="flex flex-wrap items-center gap-2">
      {chosen.length ? (
        <>
          <span
            aria-live="polite"
            className="min-w-24 text-(length:--text-small) text-foreground-soft"
          >
            {plural(chosen.length, "item", "items")} selected
          </span>
          {selectedQuestions.length > 0 && (
            <Button
              disabled={busy}
              size="sm"
              variant="ghost"
              title="Check your current Profile and saved answers. Applications can continue when their questions are answered."
              onClick={() => void bulkAction("recheck", selectedQuestions)}
            >
              Re-check{" "}
              {plural(
                selectedQuestionUnits.length,
                "selected question",
                "selected questions",
              )}
            </Button>
          )}
          {canAnswerTogether && (
            <Button
              disabled={busy}
              size="sm"
              onClick={() => setTogether({ taskIds: questions })}
            >
              Answer together
            </Button>
          )}
          <Button
            disabled={busy}
            onClick={() => void skip(chosen)}
            size="sm"
            variant="ghost"
          >
            Skip selected
          </Button>
          <Button
            disabled={busy}
            onClick={() => void park(chosen, true)}
            size="sm"
            variant="ghost"
          >
            Park
          </Button>
        </>
      ) : null}
      {archivable.length ? (
        <Button
          disabled={busy}
          onClick={() => void archive(archivable)}
          size="sm"
          variant="ghost"
        >
          Archive closed {archivable.length.toLocaleString()}
        </Button>
      ) : null}
      {chosen.length ? (
        <Button
          onClick={() => setSelected(new Set())}
          size="sm"
          variant="ghost"
        >
          Clear
        </Button>
      ) : null}
    </div>
  ) : null;
}
