import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { FitText } from "@renderer/components/ui/fit-text";
import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { X } from "lucide-react";
import { useCallback, useEffect, useRef } from "react";
import type { describeFitProgress, describeIdleSearch } from "./search-outcome";
import type { searchRecovery } from "./search-recovery";
import type { SearchStatusProps } from "./search-status-props";
import type { useKeepReading } from "./site-results";
import type {
  searchStatusPhase,
  useFitStatusActions,
} from "./use-fit-status-actions";

export function searchStatusError(input: {
  more: ReturnType<typeof useKeepReading>;
  props: SearchStatusProps;
  fit: ReturnType<typeof useFitStatusActions>;
  phase: ReturnType<typeof searchStatusPhase>;
  recovery: ReturnType<typeof searchRecovery>;
}) {
  const { more, props } = input;
  const { fitError } = input.fit;
  const { running } = input.phase;
  const { failedCount, failed, canContinue } = input.recovery;
  const displayedError:
    | { source: "search"; message: string }
    | { source: "fit"; message: string }
    | { source: "more"; message: string }
    | null = props.error
    ? { source: "search", message: props.error }
    : fitError
      ? { source: "fit", message: fitError }
      : canContinue && more.error
        ? { source: "more", message: more.error }
        : null;
  const actionError = displayedError?.message ?? null;
  const errorMessage =
    actionError ??
    (!running && props.status.fitError === NESTOR_REQUEST_REJECTED_MESSAGE
      ? NESTOR_REQUEST_REJECTED_MESSAGE
      : null);
  const errorSummary =
    failed && !running && errorMessage
      ? `${failedCount.toLocaleString()} failed · ${errorMessage}`
      : errorMessage;
  return { displayedError, actionError, errorSummary };
}
export function useSearchStatusFocus(input: {
  more: ReturnType<typeof useKeepReading>;
  props: SearchStatusProps;
  fit: ReturnType<typeof useFitStatusActions>;
  recovery: ReturnType<typeof searchRecovery>;
  error: ReturnType<typeof searchStatusError>;
  idleSearch: ReturnType<typeof describeIdleSearch>;
}) {
  const { more, props } = input;
  const { fitError, setFitError } = input.fit;
  const { canContinue } = input.recovery;
  const { displayedError, actionError } = input.error;
  const { idle } = input.idleSearch;
  const statusRef = useRef<HTMLDivElement | null>(null);
  const dismissButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocusRestoreRef = useRef(false);
  const restoreStatusFocus = useCallback(() => {
    const container = statusRef.current;
    if (!container) return;
    const adjacentButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button:not([disabled])"),
    ).find((button) => button !== dismissButtonRef.current);
    if (adjacentButton) {
      adjacentButton.focus();
      return;
    }
    const form = container.closest("section")?.querySelector("form");
    const formControl = form?.querySelector<HTMLElement>(
      'button[type="submit"]:not([disabled]), button:not([disabled])',
    );
    if (
      props.noSites &&
      idle.length === 0 &&
      formControl &&
      formControl !== dismissButtonRef.current
    ) {
      formControl.focus();
      return;
    }
    container.focus();
  }, [idle.length, props.noSites]);
  useEffect(() => {
    if (!pendingFocusRestoreRef.current || actionError !== null) return;
    pendingFocusRestoreRef.current = false;
    if (
      document.activeElement === null ||
      document.activeElement === document.body ||
      document.activeElement === dismissButtonRef.current
    ) {
      restoreStatusFocus();
    }
  }, [actionError, restoreStatusFocus]);
  const dismissActionError = () => {
    if (!displayedError) return;
    const hasRemainingError =
      (displayedError.source === "search" &&
        Boolean(fitError || (canContinue && more.error))) ||
      (displayedError.source === "fit" && Boolean(canContinue && more.error));
    if (!hasRemainingError) {
      pendingFocusRestoreRef.current = true;
      restoreStatusFocus();
    } else {
      pendingFocusRestoreRef.current = false;
    }
    if (displayedError.source === "search") {
      props.onDismissError?.();
    } else if (displayedError.source === "fit") {
      setFitError(null);
    } else {
      more.clearError();
    }
  };
  return { statusRef, dismissButtonRef, dismissActionError };
}
export function renderSearchStatusMessage(input: {
  focus: ReturnType<typeof useSearchStatusFocus>;
  phase: ReturnType<typeof searchStatusPhase>;
  recovery: ReturnType<typeof searchRecovery>;
  error: ReturnType<typeof searchStatusError>;
  idleSearch: ReturnType<typeof describeIdleSearch>;
  activity: ReturnType<typeof describeFitProgress>;
}) {
  const { dismissButtonRef, dismissActionError } = input.focus;
  const { running, fitting, progress } = input.phase;
  const { failedCount, failed } = input.recovery;
  const { actionError, errorSummary } = input.error;
  const { lines, idle, summaryHint } = input.idleSearch;
  const { progressParts, standaloneStatus, standaloneCandidates } =
    input.activity;
  const idleCandidates = fitting
    ? [`${failedCount.toLocaleString()} failed · ${standaloneStatus}`, ...lines]
    : [...new Set(idle)];
  return errorSummary ? (
    <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
      />
      <p
        className="min-w-0 flex-1 truncate text-(length:--text-small) text-foreground"
        role="alert"
        title={errorSummary}
      >
        {errorSummary}
      </p>
      {actionError ? (
        <Button
          aria-label="Dismiss search error"
          onClick={dismissActionError}
          ref={dismissButtonRef}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <X aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  ) : !running && fitting && !failed ? (
    <FitText
      boxClassName="min-w-0 flex-[1_1_10rem]"
      candidates={standaloneCandidates}
      className="text-(length:--text-small)"
      lineProps={{ role: "status" }}
    />
  ) : progress ? (
    <FitText
      boxClassName="min-w-0 flex-1"
      candidates={[
        progress.text,
        progressParts.slice(0, 2).join(" · "),
        progressParts[0] ?? "",
      ].filter((line, index, all) => line && all.indexOf(line) === index)}
      className="text-(length:--text-small) text-foreground"
      lineProps={{
        "aria-live": "polite",
        "data-search-progress": true,
      }}
      {...(progress.detail ? { title: progress.detail } : {})}
    />
  ) : idle.length === 0 ? (
    <span className="flex-1" data-status-spacer />
  ) : (
    <HintTip
      content={fitting ? `${standaloneStatus} ${summaryHint}` : summaryHint}
    >
      <span
        className={cn(
          "flex items-center gap-1.5 rounded-(--radius-small) focus-ring",
          failed ? "min-w-24" : "min-w-0",
        )}
        tabIndex={0}
      >
        {failed ? (
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
          />
        ) : null}
        <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-hidden">
          {/* Reserve the natural width of the full line so FitText can
              shorten it when needed without leaving a gap before the link. */}
          <span
            aria-hidden="true"
            className="invisible col-start-1 row-start-1 whitespace-nowrap text-(length:--text-small) tabular-nums"
          >
            {idleCandidates[0]}
          </span>
          <FitText
            boxClassName="col-start-1 row-start-1 min-w-0"
            candidates={idleCandidates}
            className={cn(
              "text-(length:--text-small) tabular-nums",
              failed ? "text-foreground" : "text-foreground-muted",
            )}
            keepShortest={failed}
            lineProps={fitting ? { role: "status" } : {}}
            title={null}
          />
        </span>
      </span>
    </HintTip>
  );
}
