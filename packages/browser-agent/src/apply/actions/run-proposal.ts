import { onProposalStart, onProposalOutcome } from "../timing/apply-clock";
import { randomUUID } from "node:crypto";
import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import { executeApplyProposal } from "./execute-proposal";
import type { ApplyProposal } from "../types";
import type {
  UploadAttemptRecord,
  DeferredFillRecord,
} from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import {
  recordAgentControlWrite,
  recordInteractionWrites,
} from "../form-state/record-writes";
import { isPrivateAuxTab, isTrackedFormPage } from "../tabs/helper-tabs";
import { openSendForPress } from "../sends/open-send";
import { saveAfterPress } from "../sends/after-press";
import { capturePreActionSnapshot } from "../sends/pre-press-snapshots";
import { observe, readPage } from "../observing/observe";
import { describeView } from "../observing/describe-view";
import { saveProgress } from "../observing/save-progress";
import { readHandedOptions } from "../needs-you/handed-controls";
import { finish } from "../needs-you/finish-run";
import { finishApplication } from "../needs-you/finish-application";
import { refuseRepeatedPress } from "./repeated-press";
import { noteFormEdit, forgetBrowsedPage } from "./form-edit";
import { recordFill } from "./record-fill";
import { recordAttachment } from "./record-attachment";
import {
  noteRefusedSubmit,
  recordUploadAttempt,
  noteUploadFacts,
  recordClickAttempt,
  recordOtherAttempt,
} from "./record-attempts";
import { sendApplication } from "../sends/send-application";
import { readLatestSelectResult } from "../run/run-config";
import { storeContextPart } from "../run/run-records";
import { applyStepShape } from "../../page/page-changes";
import { auxiliaryTab } from "../../page/page-view";

export async function runProposal(
  run: ApplyRun,
  proposal: ApplyProposal,
  callId: string = randomUUID(),
  includePage = true,
  onUploadAttempt?: (attempt: UploadAttemptRecord) => void,
  toolContext?: { signal?: AbortSignal; onProgress?: () => void },
  reuseSeenObservation = false,
  onDeferredFill?: (record: DeferredFillRecord) => void,
  thenContinue = false,
): Promise<AgentLoopToolOutcome> {
  const proposalSignal = toolContext?.signal
    ? AbortSignal.any([run.signal, toolContext.signal])
    : run.signal;
  proposalSignal.throwIfAborted();
  if (proposal.tool === "finish") {
    return await finishApplication(run, {
      proposalSignal,
      proposal,
      callId,
      toolContext,
    });
  }
  const pageWasMissing = run.page === null;
  const before = run.page ?? (await readPage(run));
  const canReuseObservation = reuseSeenObservation || pageWasMissing;
  const repeated = refuseRepeatedPress(run, {
    proposal,
    callId,
    before,
    includePage,
  });
  if (repeated) return repeated;
  if (!auxiliaryTab(before) && proposal.tool === "navigate") {
    run.lastClosedAuxPreActionSnapshot = null;
  }
  if (proposal.tool === "click" || proposal.tool === "follow_link") {
    capturePreActionSnapshot(run, before);
  }
  if (!auxiliaryTab(before) && "ref" in proposal && proposal.ref)
    run.receipts.wrote(before, proposal.ref);
  run.latestSelectResult = null;
  // Single tool calls and fill_fields entries both run here, so the
  // per-request counters are kept in this one place.
  onProposalStart(run.timingRecord, proposal);
  run.pageObservationFresh = false;
  const outcome = await executeApplyProposal(proposal, {
    config:
      proposalSignal === run.config.signal
        ? run.config
        : { ...run.config, signal: proposalSignal },
    now: run.now,
    guardState: run.guardState,
    storeContextPart: (...args) => storeContextPart(run, ...args),
    seenObservation: before,
    ...(canReuseObservation ? { reuseSeenObservation: true } : {}),
    ...(onDeferredFill ? { deferObserve: true } : {}),
    ...(toolContext?.onProgress ? { onProgress: toolContext.onProgress } : {}),
    openSendForClick: (observation, ref) => {
      if (run.receiptOnly) return undefined;
      const id = openSendForPress(run, observation, ref, "continuation");
      if (id) run.sendToolCalls.set(callId, id);
      return id;
    },
  });
  onProposalOutcome(run.timingRecord, proposal, before, outcome);
  if (outcome.kind === "finished") {
    await readHandedOptions(run, outcome.forPerson);
    const result = finish(
      run,
      outcome.reason,
      outcome.stuck,
      outcome.forPerson,
      outcome.needsPerson,
    );
    if (result.kind === "finish") {
      run.applicationClosed = outcome.applicationClosed === true;
      run.duplicateOfApplication = outcome.duplicateOfApplication;
    }
    return result;
  }
  noteFormEdit(run, { outcome, before, proposal });
  const leftBrowsingPage = forgetBrowsedPage(run, {
    proposal,
    before,
    outcome,
    thenContinue,
  });
  if (outcome.kind !== "filled" && outcome.kind !== "attached") {
    observe(
      run,
      outcome.observation,
      "openSendPress" in outcome
        ? outcome.openSendPress?.sendCallId
        : undefined,
    );
    if (proposal.tool === "read_text") run.pageObservationFresh = false;
  }
  if ("openSendPress" in outcome && outcome.openSendPress) {
    const { sendCallId, requests } = outcome.openSendPress;
    saveAfterPress(run, sendCallId, "click", requests, outcome.observation);
  }
  let deferredFill = false;
  let content: string;
  switch (outcome.kind) {
    case "filled": {
      const activeAux = auxiliaryTab(before);
      if (activeAux && isPrivateAuxTab(run, before, activeAux.id)) {
        observe(run, outcome.observation);
        content =
          "Updated the auxiliary tab field; its contents are not saved as application answers.";
        break;
      }
      ({ deferredFill, content } = recordFill(run, {
        before,
        outcome,
        onDeferredFill,
        proposal,
        deferredFill,
        activeAux,
      }));
      break;
    }
    case "attached": {
      content = recordAttachment(run, { before, proposal, outcome });
      break;
    }
    case "ready_to_send": {
      const answer = await sendApplication(run, { outcome, callId, proposal });
      if (answer.stop) return answer.stop;
      content = answer.content;
      break;
    }
    case "refused":
      content = outcome.reason;
      noteRefusedSubmit(run, { proposal, before, outcome });
      break;
    case "moved":
      content = outcome.note;
      if (
        !leftBrowsingPage &&
        !auxiliaryTab(before) &&
        !auxiliaryTab(outcome.observation) &&
        (proposal.tool === "click" ||
          proposal.tool === "follow_link" ||
          proposal.tool === "navigate") &&
        (before.url !== run.page?.url ||
          JSON.stringify(before.step) !== JSON.stringify(run.page?.step))
      )
        run.receipts.advance(before, run.now().toISOString());
      break;
    case "read":
      content = outcome.text;
      break;
    case "observed":
      content = "Current page:";
      break;
  }
  if ("openSendPress" in outcome && outcome.openSendPress)
    content += ` This press continued sendCallId=${outcome.openSendPress.sendCallId}.`;
  if (proposal.tool === "upload") {
    recordUploadAttempt(run, {
      outcome,
      before,
      proposal,
      content,
      onUploadAttempt,
    });
  }
  noteUploadFacts(run, outcome, proposal);
  if (
    proposal.tool === "click" &&
    (outcome.kind === "moved" || outcome.kind === "refused") &&
    isTrackedFormPage(run, before)
  ) {
    recordClickAttempt(run, { before, proposal, outcome, content });
  }
  recordOtherAttempt(run, { deferredFill, proposal, outcome, before });
  if (
    !deferredFill &&
    (proposal.tool === "type" ||
      proposal.tool === "select" ||
      proposal.tool === "set_checkbox" ||
      proposal.tool === "click") &&
    (outcome.kind === "filled" || outcome.kind === "moved")
  ) {
    if (
      proposal.tool !== "click" ||
      !recordInteractionWrites(run, before, outcome.observation)
    ) {
      recordAgentControlWrite(run, before, outcome.observation, proposal.ref, {
        requireChange: proposal.tool === "click" || outcome.kind === "moved",
        fromClick: proposal.tool === "click",
      });
    }
  }
  if (!deferredFill) saveProgress(run, run.page ?? outcome.observation);
  const selectResult = readLatestSelectResult(run);
  const nonStructuralOptionMiss =
    proposal.tool === "select" &&
    outcome.kind === "refused" &&
    selectResult !== null &&
    !selectResult.ok &&
    selectResult.reason === "option_not_offered" &&
    applyStepShape(before) === applyStepShape(outcome.observation);
  return {
    kind: "ok",
    status:
      outcome.kind === "refused" && (!includePage || !nonStructuralOptionMiss)
        ? "failed"
        : "done",
    progress: outcome.kind !== "refused",
    content: includePage
      ? `${content}\n\n${run.page ? describeView(run, run.page, proposal.tool === "observe") : "Page unavailable."}`
      : content,
  };
}
