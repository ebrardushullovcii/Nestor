import type { RefObject } from "react";
import type {
  ApplyJobSkip,
  ApplyEmployerNeedsYouNotice,
} from "@nestor/contracts";
import type { ShortlistBusyAction } from "../shortlist-screen-model";
import type { useToast, ToastInput } from "@renderer/components/ui/toast";
import type {
  ShortlistApplyScope,
  ShortlistApplyOptions,
  ShortlistActionState,
} from "../shortlist-screen-model";
import { showsAnotherJob } from "./shortlist-action-target";
import { type JobSelectionInput } from "@nestor/contracts";
import { useCallback } from "react";
import { NO_SELECTION, plural } from "../../lists";
import { describeError } from "../resume/notices/resume-command-error";

interface ShortlistApplyInput {
  latest: RefObject<ShortlistActionState>;
  target: (selected: boolean) => JobSelectionInput | null;
  waitsForText: (input: JobSelectionInput, readyOnly?: boolean) => boolean;
  setApplySkips: (value: ApplyJobSkip[]) => void;
  setApplyEmployerNotices: (value: ApplyEmployerNeedsYouNotice[]) => void;
  setBusy: (action: ShortlistBusyAction) => void;
  applyWatch: RefObject<Set<number>>;
  applyNotice: RefObject<"applying" | "offline" | "ai_access" | null>;
  showToast: ReturnType<typeof useToast>["showToast"];
}

export function useShortlistApply({
  latest,
  target,
  waitsForText,
  setApplySkips,
  setApplyEmployerNotices,
  setBusy,
  applyWatch,
  applyNotice,
  showToast,
}: ShortlistApplyInput) {
  /**
   * Applies the ticked jobs or open job, or makes a bulk choice across
   * the matching tab or the loaded page.
   */
  const apply = useCallback(
    async (
      scope: ShortlistApplyScope = "open",
      options: ShortlistApplyOptions = {},
    ) => {
      const { activeId, view, tab } = latest.current;
      if (latest.current.busy !== null) return;
      if (scope === "open" && showsAnotherJob(latest.current)) return;
      const input = applySelection(scope, options, latest.current, target);
      if (!hasSelectedJobs(input)) return;
      if (waitsForText(input, scope === "all")) return;
      // Ticked rows apply with bulk rules even when only one is ticked, the
      // same rules their count shows; the open job's Apply is the per-job path.
      const bulk = usesBulkApplyRules(scope, input);
      setApplySkips([]);
      setApplyEmployerNotices([]);
      setBusy("apply");
      try {
        await view.flush(input);
        const result = await window.nestor.jobFinder.applyJobs({
          selection: input,
          ...(bulk ? { bulk: true } : {}),
          ...(options.skipEmployersWithOpenNeedsYou
            ? { skipEmployersWithOpenNeedsYou: true }
            : {}),
        });
        const source = latest.current.tabs[tab];
        if (result.queued > 0) {
          if (scope !== "open") source.setSelection(NO_SELECTION);
          else if (activeId !== null) source.exclude(activeId);
        }
        setApplySkips(result.skipped);
        setApplyEmployerNotices(result.employerNeedsYouNotices ?? []);
        for (const id of result.queuedJobIds) applyWatch.current.add(id);
        // Offline work waits for a connection rather than applying.
        const offlineNow = result.queued > 0 && navigator.onLine === false;
        applyNotice.current =
          result.queued > 0 ? (offlineNow ? "offline" : "applying") : null;
        showToast(describeApplyReceipt(result, offlineNow));
        // Keep Apply pending until the application replaces it in the pane.
        if (result.queued > 0) await source.list.refresh();
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        setBusy(null);
      }
    },
    [showToast, target],
  );

  return { apply };
}

function applySelection(
  scope: ShortlistApplyScope,
  options: ShortlistApplyOptions,
  state: ShortlistActionState,
  target: ShortlistApplyInput["target"],
): JobSelectionInput | null {
  return scope === "all"
    ? options.namedJobId !== undefined
      ? { ids: [options.namedJobId] }
      : { filter: state.filter, except: [] }
    : scope === "page"
      ? {
          ids: state.list.rows
            .filter((row) => row.canApplyInBulk)
            .map((row) => row.id),
        }
      : target(scope === "selected");
}

function describeApplyReceipt(
  result: Awaited<ReturnType<typeof window.nestor.jobFinder.applyJobs>>,
  offlineNow: boolean,
): ToastInput {
  const employerNoticeText =
    result.employerNeedsYouNotices && result.employerNeedsYouNotices.length > 0
      ? `${result.employerNeedsYouNotices.map((notice) => `${notice.company} (${notice.openTaskCount} open)`).join(", ")} already have unresolved Needs you items.`
      : null;
  return {
    id: "shortlisted-apply",
    title:
      result.queued > 0
        ? offlineNow
          ? `${plural(result.queued, "application")} waiting for a connection`
          : `Applying to ${plural(result.queued, "job")}`
        : "No applications queued",
    description:
      employerNoticeText ??
      (result.skipped.length > 0
        ? "See the jobs that weren’t queued in Shortlisted."
        : result.queued > 0
          ? offlineNow
            ? "Apply continues when you reconnect."
            : "Follow progress in Applications."
          : "No jobs match this selection now."),
    tone:
      result.queued === 0 || employerNoticeText || offlineNow
        ? "warning"
        : "neutral",
  };
}

function hasSelectedJobs(
  input: JobSelectionInput | null,
): input is JobSelectionInput {
  return input !== null && (!("ids" in input) || input.ids.length > 0);
}

function usesBulkApplyRules(
  scope: ShortlistApplyScope,
  input: JobSelectionInput,
) {
  return scope !== "open" || !("ids" in input) || input.ids.length > 1;
}
