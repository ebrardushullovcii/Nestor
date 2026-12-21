import { HintTip } from "@renderer/components/ui/tooltip";
import type {
  JobCommandInput,
  RescoreSavedJobsPreview,
  RescoreSavedScope,
  SelectedFitPreview,
} from "@nestor/contracts";
import { RefreshCw } from "lucide-react";
import {
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";

import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { useToast } from "@renderer/components/ui/toast";
import { useJobFinderOverlayOwnership } from "@renderer/features/job-finder/lib/job-finder-overlay-ownership";
import { plural } from "@renderer/features/job-lists";

const SCOPE_OPTIONS = [
  { value: "missing_and_stale", label: "Missing & stale" },
  { value: "found", label: "Found jobs" },
  { value: "found_and_hidden", label: "Found & hidden jobs" },
] as const satisfies readonly SegmentedControlOption<RescoreSavedScope>[];

const SCOPE_WORDS: Record<RescoreSavedScope, string> = {
  missing_and_stale:
    "Only open Found jobs with no score yet or an earlier score.",
  found: "Every open job in Found.",
  found_and_hidden: "Every open job in Found and in Hidden.",
};

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (Error: )?/u,
        "",
      ) || fallback
    : fallback;
}

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * An estimate in dollars: "$0.00" when nothing runs, "<$0.01" when tiny,
 * otherwise "~$2.84" (the tilde says it is an estimate).
 */
export function formatEstimateUsd(amount: number): string {
  if (!(amount > 0)) return usd.format(0);
  if (amount < 0.01) return `<${usd.format(0.01)}`;
  return `~${usd.format(amount)}`;
}

/** The quiet breakdown under the row count, only the parts that are there. */
function breakdown(preview: RescoreSavedJobsPreview): string[] {
  const parts: string[] = [];
  if (preview.scope === "found_and_hidden")
    parts.push(
      `${preview.foundCount.toLocaleString()} found`,
      `${preview.hiddenCount.toLocaleString()} hidden`,
    );
  if (preview.cachedCount > 0)
    parts.push(`${preview.cachedCount.toLocaleString()} with a current score`);
  if (preview.deferredCount > 0)
    parts.push(
      `${preview.deferredCount.toLocaleString()} with an earlier score`,
    );
  const unscored = preview.unscoredCount ?? 0;
  if (unscored > 0) parts.push(`${unscored.toLocaleString()} without a score`);
  const queuedOther = Math.max(0, preview.alreadyQueuedCount - unscored);
  if (queuedOther > 0)
    parts.push(
      `${queuedOther.toLocaleString()} already waiting for a score`,
    );
  return parts;
}

type Selection = JobCommandInput<"rescore_selected_preview">;
export type RescoreOpenRequest = Selection | { scope: RescoreSavedScope };
export type RescoreSelection = (request: RescoreOpenRequest) => void;

type PreviewState =
  | { kind: "loading"; scope: RescoreSavedScope }
  | {
      kind: "ready";
      preview: RescoreSavedJobsPreview & { ids?: SelectedFitPreview["ids"] };
    }
  | { kind: "error"; scope: RescoreSavedScope; message: string };

/**
 * "Re-score saved jobs": asks for fresh fit scores on jobs already found.
 * The first press only opens a preview of what would run (which jobs, how
 * many, and the estimated OpenCode Go allowance); nothing is queued until
 * the person confirms there.
 */
export function RescoreSavedJobs(props: {
  /** The same dialog stays mounted if a live list loses its selection. */
  ref?: Ref<RescoreSelection>;
  onSelectedQueued?: () => void;
  onOpenAiSettings?: () => void;
  /** False hides the action: there is no saved job to score again. */
  available: boolean;
}) {
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<RescoreSavedScope>("found");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [state, setState] = useState<PreviewState>({
    kind: "loading",
    scope: "found",
  });
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Every preview request takes a number; only the latest one may answer,
  // so a slow answer for the scope the person left never replaces the one
  // they are looking at.
  const requestRef = useRef(0);
  // Every opening of the dialog takes a number; `openInstanceRef` holds the
  // one on screen (null while closed). A re-score that settles after its
  // dialog was closed, or closed and opened again, must not close or write
  // into the dialog the person is looking at now.
  const dialogInstanceRef = useRef(0);
  const openInstanceRef = useRef<number | null>(null);
  // The lock belongs to the live request, not to the dialog: closing never
  // releases it, only that request settling does. The ref also stops a
  // second click landing before React re-renders the disabled button.
  const submittingRef = useRef(false);

  const loadPreview = useCallback(
    (next: RescoreSavedScope, selected: Selection | null) => {
      const request = ++requestRef.current;
      setState({ kind: "loading", scope: next });
      const read = selected
        ? window.nestor.jobs.run("rescore_selected_preview", selected)
        : window.nestor.jobs.run("rescore_saved_preview", { scope: next });
      read
        .then((preview) => {
          if (request !== requestRef.current) return;
          setState({ kind: "ready", preview });
        })
        .catch((error: unknown) => {
          if (request !== requestRef.current) return;
          setState({
            kind: "error",
            scope: next,
            message: describeError(error, "Couldn’t count your saved jobs."),
          });
        });
    },
    [],
  );

  const close = useCallback(() => {
    // An answer that arrives after closing is for a preview no one sees.
    requestRef.current += 1;
    openInstanceRef.current = null;
    setOpen(false);
    setSubmitError(null);
  }, []);

  // The shell's own shortcuts ("/", "?", Cmd/Ctrl+B) stand down while this
  // dialog owns the window.
  useJobFinderOverlayOwnership({ active: open, close, modal: true });

  const openPreview = useCallback(
    (request: RescoreOpenRequest | null) => {
      openInstanceRef.current = ++dialogInstanceRef.current;
      const initialScope: RescoreSavedScope =
        request && "scope" in request ? request.scope : "found";
      const selected: Selection | null =
        request && !("scope" in request) ? request : null;
      setScope(initialScope);
      setSelection(selected);
      setSubmitError(null);
      setOpen(true);
      loadPreview(initialScope, selected);
    },
    [loadPreview],
  );
  useImperativeHandle(props.ref, () => openPreview, [openPreview]);

  const chooseScope = (next: RescoreSavedScope) => {
    setScope(next);
    setSubmitError(null);
    loadPreview(next, null);
  };

  const preview =
    state.kind === "ready" && state.preview.scope === scope
      ? state.preview
      : null;
  const rowCount = preview?.rowCount ?? 0;
  const frozenIds = preview?.ids ?? [];
  const canConfirm =
    preview !== null &&
    rowCount > 0 &&
    !submitting &&
    (!selection || frozenIds.length === rowCount);

  const confirm = async () => {
    if (!canConfirm || submittingRef.current) return;
    const instance = openInstanceRef.current;
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = selection
        ? await window.nestor.jobs.run("rescore_selected_jobs", {
            ids: frozenIds,
          })
        : await window.nestor.jobs.run("rescore_saved_jobs", { scope });
      submittingRef.current = false;
      setSubmitting(false);
      if (instance !== null && openInstanceRef.current === instance) {
        close();
        if (selection && result.queued > 0) props.onSelectedQueued?.();
      }
      showToast({
        id: "find-jobs-rescore",
        title:
          result.queued > 0
            ? scope === "missing_and_stale" && !selection
              ? `Scoring ${plural(result.queued, "missing or stale job")}`
              : `Re-scoring ${plural(result.queued, "saved job")}`
            : "No saved jobs needed a new score",
        ...(result.queued > 0
          ? {
              tone: "success" as const,
              description:
                "Current scores stay in the list until each new one arrives.",
            }
          : {}),
      });
    } catch (error) {
      submittingRef.current = false;
      setSubmitting(false);
      const message = describeError(error, "Couldn’t start the re-score.");
      // A failure stays next to the button it concerns. Once that dialog is
      // gone (closed, or closed and opened again), the toast is the only
      // place left to say it.
      if (instance !== null && openInstanceRef.current === instance) {
        setSubmitError(message);
      } else {
        showToast({
          id: "find-jobs-rescore",
          title: "Couldn’t start the re-score",
          tone: "warning",
          description: message,
        });
      }
    }
  };

  // With no saved job the action is not offered; a preview already open
  // stays until the person closes it (it then reads 0 jobs).
  if (!props.available && !open) return null;

  const confirmLabel = preview
    ? rowCount > 0
      ? scope === "missing_and_stale" && !selection
        ? `Score ${plural(rowCount, "job")}`
        : `Re-score ${plural(rowCount, "job")}`
      : "Nothing to re-score"
    : scope === "missing_and_stale" && !selection
      ? "Score jobs"
      : "Re-score jobs";
  const parts = preview ? breakdown(preview) : [];

  return (
    <>
      {props.available ? (
        <HintTip content="Preview which saved jobs will get a fresh fit score and the estimated cost before you confirm.">
          <Button
            onClick={() => openPreview(null)}
            size="toolbar"
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" />
            Re-score saved jobs
          </Button>
        </HintTip>
      ) : null}
      <Dialog
        closeLabel="Cancel re-score"
        description="Asks for a fresh fit score on jobs you already found. Nothing runs until you confirm."
        footer={
          <>
            <Button onClick={close} size="sm" type="button" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={!canConfirm}
              onClick={() => void confirm()}
              size="sm"
              type="button"
            >
              {submitting ? "Starting…" : confirmLabel}
            </Button>
          </>
        }
        onClose={close}
        open={open}
        title={selection ? "Re-score selected jobs" : "Re-score saved jobs"}
      >
        <div className="grid min-w-0 gap-4 p-1" data-rescore-preview>
          {selection ? (
            <p className="text-(length:--text-small) leading-5 text-foreground-soft">
              Only the open Found jobs in this preview will be re-scored. New
              matches won’t be added. Jobs that leave Found or close will be
              skipped.
            </p>
          ) : (
            <div className="grid gap-2">
              <SegmentedControl
                label="Jobs to re-score"
                onValueChange={chooseScope}
                options={SCOPE_OPTIONS}
                value={scope}
              />
              <p className="text-(length:--text-small) leading-5 text-foreground-soft">
                <span className="font-medium text-foreground">
                  {SCOPE_WORDS[scope]}
                </span>{" "}
                Applied and closed listings are left out. Current scores stay in
                the list until each new one arrives, and shortlisted, ready and
                on-screen jobs keep refreshing on their own as before.
              </p>
            </div>
          )}

          <dl
            aria-busy={state.kind === "loading" || undefined}
            className="grid gap-3 rounded-(--radius-small) border border-(--border-subtle) p-3"
          >
            <div className="grid gap-0.5" data-rescore-rows>
              <dt className="text-(length:--text-small) text-foreground-soft">
                Jobs
              </dt>
              <dd className="text-base font-medium tabular-nums text-foreground">
                {preview
                  ? plural(rowCount, "job")
                  : state.kind === "loading"
                    ? "Counting…"
                    : "–"}
              </dd>
              {parts.length > 0 ? (
                <dd className="text-(length:--text-small) leading-5 tabular-nums text-foreground-soft">
                  {parts.join(" · ")}
                </dd>
              ) : null}
            </div>
            <div className="grid gap-0.5" data-rescore-allowance>
              <dt className="text-(length:--text-small) text-foreground-soft">
                Estimated cost
              </dt>
              <dd className="text-base font-medium tabular-nums text-foreground">
                {preview
                  ? `${formatEstimateUsd(rowCount > 0 ? preview.estimatedAllowanceUsd : 0)} OpenCode Go allowance`
                  : state.kind === "loading"
                    ? "Estimating…"
                    : "–"}
              </dd>
              {preview && rowCount > 0 ? (
                <dd className="text-(length:--text-small) leading-5 tabular-nums text-foreground-soft">
                  {[
                    `${formatEstimateUsd(preview.estimatedListCostUsd)} at list price`,
                    preview.modelLabel,
                    `${preview.estimatedBatches.toLocaleString()} ${preview.estimatedBatches === 1 ? "batch" : "batches"}`,
                  ].join(" · ")}
                </dd>
              ) : null}
              {preview && rowCount > 0 && preview.pricingAssumption ? (
                <dd
                  className="text-(length:--text-small) leading-5 text-foreground-soft"
                  data-rescore-pricing-assumption
                  data-baseline-pricing={
                    preview.usesBaselinePricing ? "true" : undefined
                  }
                >
                  {preview.pricingAssumption}
                </dd>
              ) : null}
            </div>
          </dl>

          {preview && rowCount === 0 ? (
            <p
              className="text-(length:--text-small) leading-5 text-foreground-soft"
              role="status"
            >
              No open saved jobs in this choice need a score.
            </p>
          ) : null}
          {state.kind === "error" ? (
            <div
              className="flex flex-wrap items-center gap-2 text-(length:--text-small) leading-5 text-(--destructive)"
              role="alert"
            >
              <span className="min-w-0 flex-1">{state.message}</span>
              <Button
                onClick={() => loadPreview(scope, selection)}
                size="xs"
                type="button"
                variant="outline"
              >
                Try again
              </Button>
            </div>
          ) : null}
          {submitError ? (
            <p
              className="text-(length:--text-small) leading-5 text-(--destructive)"
              role="alert"
            >
              {submitError}
            </p>
          ) : null}
          {submitError && props.onOpenAiSettings ? (
            <Button
              className="w-fit"
              onClick={() => {
                close();
                props.onOpenAiSettings?.();
              }}
              type="button"
              size="sm"
              variant="outline"
            >
              Open AI settings
            </Button>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}
