import type {
  JobSelectionInput,
  ApplyJobSkip,
  ApplyEmployerNeedsYouNotice,
  ShortlistedApplication,
} from "@nestor/contracts";
import type { ShortlistBusyAction } from "../../shortlist-screen-model";
import type { useToast } from "@renderer/components/ui/toast";
import {
  collectSelectedApprovals,
  approveDrafts,
} from "./shortlist-approval-drafts";
import {
  showApprovalOutcome,
  type ApprovalResult,
} from "./shortlist-approval-outcome";
import type {
  ShortlistActionState,
  ShortlistApproveOptions,
  SettledShortlistRow,
} from "../../shortlist-screen-model";
import type { Tab } from "../../list/use-shortlist-tab";
import type { RefObject } from "react";
import { showsAnotherJob } from "../shortlist-action-target";
import { useCallback } from "react";
import { NO_SELECTION } from "../../../lists";
import { applyFailed } from "../../../shared/resume/resume-format";
import { describeError } from "../../resume/notices/resume-command-error";

interface ShortlistApprovalInput {
  latest: RefObject<ShortlistActionState>;
  approvalPending: RefObject<boolean>;
  target: (selected: boolean) => JobSelectionInput | null;
  waitsForText: (input: JobSelectionInput, readyOnly?: boolean) => boolean;
  setBusy: (action: ShortlistBusyAction) => void;
  showToast: ReturnType<typeof useToast>["showToast"];
  setApplySkips: (value: ApplyJobSkip[]) => void;
  setApplyEmployerNotices: (value: ApplyEmployerNeedsYouNotice[]) => void;
  applyWatch: RefObject<Set<number>>;
  setSettled: (row: SettledShortlistRow | null) => void;
}

export function useShortlistApproval({
  latest,
  approvalPending,
  target,
  waitsForText,
  setBusy,
  showToast,
  setApplySkips,
  setApplyEmployerNotices,
  applyWatch,
  setSettled,
}: ShortlistApprovalInput) {
  /** Plain approval keeps the open row settled. Approve & Apply advances it. */
  const approve = useCallback(
    async (options: ShortlistApproveOptions = {}) => {
      const { activeId, view, selection, tab, filter, sort, busy } =
        latest.current;
      if (busy !== null || approvalPending.current) return;
      const ticked = !!options.selected;
      const decision = prepareApproval(
        latest.current,
        options,
        target,
        waitsForText,
      );
      if (!decision) return;
      const { waitingOnThePerson, continuing, queueApply } = decision;
      approvalPending.current = true;
      setBusy(queueApply ? "approve_apply" : "approve");
      const approved: number[] = [];
      const failures = new Map<number, string>();

      const result: ApprovalResult = {
        approved,
        failures,
        titles: new Map(
          latest.current.list.rows.map((row) => [row.id, row.title]),
        ),
        queuedCount: 0,
        queueError: null,
        skippedAggressive: 0,
      };
      try {
        const includeAggressive = ticked && !!options.includeAggressive;
        const { ids, aggressiveVersions } = ticked
          ? await collectSelectedApprovals(
              { selection, tab, filter, sort },
              result,
              includeAggressive,
            )
          : {
              ids: activeId === null ? [] : [activeId],
              aggressiveVersions: new Map<number, string>(),
            };
        if (ids.length === 0 && failures.size === 0)
          showToast({
            title:
              result.skippedAggressive > 0
                ? "Aggressive resumes need individual review"
                : "No resumes are ready to approve yet",
            description:
              result.skippedAggressive > 0
                ? "Open each Aggressive draft to review its proposed assumptions before approving."
                : "They stay in To review.",
          });
        await approveDrafts(
          { ids, aggressiveVersions, ticked, activeId, view },
          result,
        );
        const jobFinder = (window.nestor as Partial<typeof window.nestor>)
          .jobFinder;
        if (queueApply && approved.length > 0 && jobFinder?.applyJobs) {
          await queueApprovedResumes(result, jobFinder, {
            setApplySkips,
            setApplyEmployerNotices,
            applyWatch,
          });
        }
      } catch (error) {
        showToast({ title: describeError(error), tone: "warning" });
      } finally {
        settleApprovedJobs(
          latest.current,
          result,
          { tab, ticked, queueApply },
          setSettled,
        );
        setBusy(null);
        approvalPending.current = false;
        if (failures.size > 0) {
          // A new selection made while the batch was running belongs to the person.
          latest.current.tabs[tab].setSelection((current) =>
            current === selection
              ? { all: false, ids: new Set(failures.keys()), anchor: null }
              : current,
          );
        }
        showApprovalOutcome(showToast, result, {
          ticked,
          jobTitle: view.job?.title,
          continuing,
          waitingOnThePerson,
          queueApply,
        });
      }
    },
    [showToast],
  );
  const approveAndApply = useCallback(
    () => approve({ queueApply: true }),
    [approve],
  );
  return { approve, approveAndApply };
}
function settleApprovedJobs(
  current: ShortlistActionState,
  result: Pick<ApprovalResult, "approved" | "failures">,
  action: { tab: Tab; ticked: boolean; queueApply: boolean | undefined },
  setSettled: (row: SettledShortlistRow | null) => void,
) {
  const { approved, failures } = result;
  const { tab, ticked, queueApply } = action;
  const gone = new Set(approved);
  const settleId =
    !ticked && !queueApply && approved.length === 1 && !failures.size
      ? approved[0]!
      : null;
  const settleAt =
    settleId === null || current.activeId !== settleId
      ? -1
      : current.list.rows.findIndex((row) => row.id === settleId);
  if (settleAt >= 0) {
    // Plain Approve (A): the draft stays open and its row stays where
    // it was, marked approved, until the person moves on.
    const rows = current.list.rows;
    const row = rows[settleAt]!;
    setSettled({
      row: {
        ...row,
        ...(row.resume
          ? {
              resume: {
                ...row.resume,
                approvedAt: new Date().toISOString(),
              },
            }
          : {}),
      },
      stage: tab,
      beforeId: rows[settleAt + 1]?.id ?? null,
      index: settleAt,
    });
    void current.tabs[tab].list.refresh();
  } else if (approved.length > 0) {
    const source = current.tabs[tab];
    source.list.removeRows((id) => gone.has(id));
    // Removing rows invalidates any read started by the approval's
    // change event. Refresh once per batch for counts and the next row.
    void source.list.refresh();
    if (!failures.size && ticked) source.setSelection(NO_SELECTION);
  }
}

function prepareApproval(
  state: ShortlistActionState,
  options: ShortlistApproveOptions,
  target: ShortlistApprovalInput["target"],
  waitsForText: ShortlistApprovalInput["waitsForText"],
) {
  const { activeId, view } = state;
  const ticked = !!options.selected;
  if (!ticked && showsAnotherJob(state)) return null;
  const chosen = target(ticked);
  if (chosen && waitsForText(chosen)) return null;
  if (!ticked && (activeId === null || view.resume?.state !== "ready"))
    return null;
  const existing = !ticked
    ? state.list.rows.find((row) => row.id === activeId)?.application
    : null;
  // Its own application carries on with the approved file: nothing new to queue.
  const waitingOnThePerson = waitingForApplicant(existing?.lane);
  const continuing =
    waitingOnThePerson ||
    existing?.lane === "working" ||
    existing?.lane === "awaiting_approval";
  // The keys do what the pane's buttons do: on an application that ended
  // another way (its posting closed, skipped, sent) it offers no Apply.
  if (existing && !continuing && !applyFailed(existing)) return null;
  const queueApply = options.queueApply && !continuing;
  return { waitingOnThePerson, continuing, queueApply };
}

async function queueApprovedResumes(
  result: ApprovalResult,
  jobFinder: typeof window.nestor.jobFinder,
  {
    setApplySkips,
    setApplyEmployerNotices,
    applyWatch,
  }: Pick<
    ShortlistApprovalInput,
    "setApplySkips" | "setApplyEmployerNotices" | "applyWatch"
  >,
) {
  const { approved } = result;
  try {
    const queued = await jobFinder.applyJobs({
      selection: { ids: approved },
      ...(approved.length > 1 ? { bulk: true } : {}),
    });
    result.queuedCount = queued.queued;
    setApplySkips(queued.skipped);
    setApplyEmployerNotices(queued.employerNeedsYouNotices ?? []);
    for (const id of queued.queuedJobIds) applyWatch.current.add(id);
  } catch (error) {
    result.queueError = describeError(error);
  }
}

function waitingForApplicant(lane: ShortlistedApplication["lane"] | undefined) {
  return lane === "needs_you" || lane === "parked";
}
