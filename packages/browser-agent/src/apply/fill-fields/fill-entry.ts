import { onEntriesNotAttempted } from "../timing/apply-clock";
import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import { describeBrowserError } from "@nestor/contracts";
import { traceOurs } from "@nestor/core/run-trace";
import { runProposal } from "../actions/run-proposal";
import {
  isObservedUploadRejection,
  isPendingUpload,
} from "../attachments/run-attachments";
import type {
  DeferredFillRecord,
  UploadAttemptRecord,
} from "../run/run-records";
import { isPrivateAuxTab } from "../tabs/helper-tabs";
import type { ApplyProposal } from "../types";
import {
  describeBatch,
  entriesNotAttempted,
  failBatch,
  finishNotHonored,
  markEntryFailed,
  nameEntries,
  pageRefs,
  type FillBatch,
} from "./fill-batch";
import { findRedrawnField } from "./redrawn-field";
import { settlePendingFills } from "./settle-fills";
import { note } from "../run/run-records";
import { readPage } from "../observing/observe";
import { auxiliaryTab } from "../../page/page-view";

/** One entry of the batch. An answer here ends the batch. */
export async function fillEntry(
  batch: FillBatch,
  index: number,
  entry: ApplyProposal,
): Promise<AgentLoopToolOutcome | null> {
  const { run, request, context } = batch;
  let step = entry;
  context.signal?.throwIfAborted();
  await settleBeforeEntry(batch, step);
  // Continue/Next only follows a batch whose every entry went through,
  // the same rule a failed upload already applies.
  if (
    request.thenContinue &&
    index === batch.steps.length - 1 &&
    batch.failedEntries.length
  ) {
    batch.lines.push(
      `${index + 1}. click ${request.thenContinue}: not attempted. Continue not pressed: ${nameEntries(batch.failedEntries)} failed.`,
    );
    onEntriesNotAttempted(run.timingRecord, 1);
    return null;
  }
  const plannedRef = "ref" in step ? step.ref : undefined;
  const moved =
    plannedRef && isGone(batch, plannedRef)
      ? findRedrawnField(batch, plannedRef)
      : null;
  if (moved) step = { ...step, ref: moved } as ApplyProposal;
  if ("ref" in step && step.ref && isGone(batch, step.ref)) {
    await settlePendingFills(batch);
    return stopAtMissingField(batch, index, step.ref);
  }
  try {
    const isPrivateTab = Boolean(
      run.page &&
      auxiliaryTab(run.page) &&
      isPrivateAuxTab(run, run.page, auxiliaryTab(run.page)!.id),
    );
    const canDefer =
      !isPrivateTab &&
      (step.tool === "type" ||
        step.tool === "select" ||
        step.tool === "set_checkbox");
    let attempt = await attemptEntry(batch, index, step, canDefer);
    // The page redrew this field while the entry ran: run it once on
    // the redrawn field, the first attempt on the live control — but
    // never retry an upload the site already rejected.
    const redrawn =
      !attempt.uploadRejected &&
      attempt.result.kind === "ok" &&
      attempt.result.status === "failed" &&
      "ref" in step &&
      step.ref &&
      !pageRefs(run.page).has(step.ref)
        ? findRedrawnField(batch, step.ref)
        : null;
    if (redrawn) {
      step = { ...step, ref: redrawn } as ApplyProposal;
      attempt = await attemptEntry(batch, index, step, canDefer);
    }
    const { result } = attempt;
    if (result.kind !== "ok")
      return await endRunInBatch(batch, index, step, result);
    const ref = "ref" in step ? step.ref : undefined;
    if (
      result.status === "failed" &&
      ref &&
      isGone(batch, ref) &&
      step.tool !== "upload"
    )
      return stopAtMissingField(batch, index, ref);
    recordEntry(batch, { index, step, plannedRef, ref, attempt, result });
    return step.tool === "upload"
      ? stopAfterUpload(batch, index, attempt, result)
      : null;
  } catch (error) {
    context.signal?.throwIfAborted();
    return recoverFromEntryError(batch, index, step, error);
  }
}

function isGone(batch: FillBatch, ref: string) {
  return batch.plannedRefs.has(ref) && !pageRefs(batch.run.page).has(ref);
}

/** A press needs the page read back first, and so does a second write to the same field, except another pick in a multi-choice list. */
async function settleBeforeEntry(batch: FillBatch, step: ApplyProposal) {
  const ref = "ref" in step ? step.ref : undefined;
  const earlier =
    ref !== undefined && batch.pendingRefs.has(ref)
      ? batch.pendingFills.filter((fill) => fill.ref === ref)
      : [];
  const isAnotherPick =
    earlier.length > 0 &&
    step.tool === "select" &&
    earlier.every(
      (fill) =>
        fill.proposal.tool === "select" &&
        (fill.control?.answerControlType === "multi_choice" ||
          fill.control?.selectedItems !== undefined),
    );
  if (step.tool === "click" || (earlier.length > 0 && !isAnotherPick))
    await settlePendingFills(batch);
}

type EntryAttempt = Awaited<ReturnType<typeof attemptEntry>>;
type EntryResult = Extract<AgentLoopToolOutcome, { kind: "ok" }>;

async function attemptEntry(
  batch: FillBatch,
  index: number,
  step: ApplyProposal,
  canDefer: boolean,
) {
  const { run } = batch;
  const noted: {
    upload: UploadAttemptRecord | null;
    deferred: DeferredFillRecord | null;
  } = { upload: null, deferred: null };
  const pageBefore = run.page;
  const result = await runProposal(
    run,
    step,
    `${batch.callId}:${index}`,
    false,
    step.tool === "upload"
      ? (attempt) => {
          noted.upload = attempt;
        }
      : undefined,
    batch.context,
    batch.pageFresh,
    canDefer
      ? (record) => {
          noted.deferred = record;
        }
      : undefined,
    Boolean(batch.request.thenContinue && index === batch.steps.length - 1),
  );
  const observedFresh = run.page !== null && run.page !== pageBefore;
  batch.pageFresh = Boolean(run.page);
  if (!noted.deferred)
    await settlePendingFills(batch, observedFresh ? run.page : undefined);
  return {
    result,
    ...noted,
    uploadRejected:
      step.tool === "upload" && isObservedUploadRejection(noted.upload),
  };
}

function recordEntry(
  batch: FillBatch,
  input: {
    index: number;
    step: ApplyProposal;
    plannedRef: string | undefined;
    ref: string | undefined;
    attempt: EntryAttempt;
    result: EntryResult;
  },
) {
  const { index, step, plannedRef, ref, attempt, result } = input;
  if (result.status === "failed") markEntryFailed(batch, index + 1);
  const lineIndex = batch.lines.length;
  batch.lines.push(
    `${index + 1}. ${step.tool}${ref ? ` ${ref}` : ""}${plannedRef && ref && plannedRef !== ref ? ` (planned as ${plannedRef}; the page redrew that field)` : ""}: ${result.content}`,
  );
  if (attempt.deferred) {
    batch.pendingFills.push({
      ...attempt.deferred,
      entryNumber: index + 1,
      lineIndex,
      ...(plannedRef ? { plannedRef } : {}),
    });
    batch.pendingRefs.add(attempt.deferred.ref);
  }
}

function stopAtMissingField(batch: FillBatch, index: number, ref: string) {
  const reason = `planned ref ${ref} is stale or missing; observe again`;
  batch.lines.push(
    ...entriesNotAttempted(batch, index, reason),
    ...finishNotHonored(
      batch,
      `entry ${index + 1}'s field is no longer on the page.`,
    ),
  );
  traceOurs("browser-agent/fill_fields", "blocked", reason);
  return failBatch(batch, index > 0);
}

/** The entry ended the whole run. The entries it left out go into what the model reads back. */
async function endRunInBatch(
  batch: FillBatch,
  index: number,
  step: ApplyProposal,
  result: Exclude<AgentLoopToolOutcome, { kind: "ok" }>,
): Promise<AgentLoopToolOutcome> {
  await settlePendingFills(batch);
  const remaining = entriesNotAttempted(
    batch,
    index + 1,
    `the ${step.tool} operation ended the run`,
  );
  if (!remaining.length) return result;
  const detail = [...batch.lines, ...remaining].join("\n");
  note(batch.run, detail);
  if (result.kind === "finish")
    return { ...result, finish: { ...result.finish, output: detail } };
  return { ...result, reason: `${result.reason}\n${detail}` };
}

function stopAfterUpload(
  batch: FillBatch,
  index: number,
  { upload, uploadRejected }: EntryAttempt,
  result: EntryResult,
): AgentLoopToolOutcome | null {
  const failed = uploadRejected || result.status === "failed";
  // A pending file transfer is not a completed batch entry. Parsing
  // can still redraw or overwrite every field that follows it.
  if (!failed && isPendingUpload(upload)) {
    const reason = `entry ${index + 1} (upload) is pending`;
    batch.lines.push(
      ...entriesNotAttempted(batch, index + 1, reason),
      ...(batch.request.thenContinue
        ? [`Continue not pressed: ${reason}`]
        : []),
      ...finishNotHonored(batch, reason),
      "Wait for processing, then inspect the file and required fields before continuing.",
    );
    return { kind: "ok", content: describeBatch(batch), progress: true };
  }
  if (!failed) return null;
  markEntryFailed(batch, index + 1);
  return stopAfterFailedUpload(
    batch,
    index,
    uploadRejected
      ? "the site rejected or cleared the upload; inspect the updated page before continuing"
      : "the upload failed; inspect the updated page before continuing",
    index > 0 || Boolean(result.progress),
  );
}

function stopAfterFailedUpload(
  batch: FillBatch,
  index: number,
  reason: string,
  progress: boolean,
) {
  if (index + 1 >= batch.steps.length) return null;
  batch.lines.push(
    ...entriesNotAttempted(batch, index + 1, reason),
    ...(batch.request.thenContinue
      ? [`Continue not pressed: entry ${index + 1} failed.`]
      : []),
    ...finishNotHonored(batch, `entry ${index + 1} (upload) failed.`),
  );
  return failBatch(batch, progress);
}

async function recoverFromEntryError(
  batch: FillBatch,
  index: number,
  step: ApplyProposal,
  error: unknown,
) {
  markEntryFailed(batch, index + 1);
  batch.lines.push(
    `${index + 1}. ${step.tool}: failed (${describeBrowserError(error, "The browser action failed.")}).`,
  );
  try {
    await readPage(batch.run);
    batch.pageFresh = Boolean(batch.run.page);
    await settlePendingFills(batch, batch.run.page);
  } catch (readError) {
    batch.pageFresh = false;
    batch.lines.push(
      `The page read failed: ${describeBrowserError(readError, "The page could not be read; observe again.")}`,
    );
  }
  return step.tool === "upload"
    ? stopAfterFailedUpload(
        batch,
        index,
        "the upload failed; inspect the updated page before continuing",
        index > 0,
      )
    : null;
}
