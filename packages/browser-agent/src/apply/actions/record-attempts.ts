import {
  noteChallengeRejection,
  noteChallengeWait,
} from "../attempts/note-challenge";
import { noteStallWait } from "../attempts/note-stall-input";
import { screenKey } from "../form-state/form-replay";
import { currentUploadControl } from "../attachments/attachment-facts";
import { type ApplyExecutionOutcome } from "./execution";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyFormObservation, ApplyProposal } from "../types";
import type { UploadAttemptRecord } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import {
  auxiliaryTab,
  tabScreenKey,
  isTrackedFormPage,
} from "../tabs/helper-tabs";
import { note } from "../run/run-records";
import { forgetChallengeViewport } from "../attempts/challenge-state";
import { forgetStallViewport } from "../attempts/stall-state";
import {
  noteStallSubmitRefusal,
  noteStallClick,
  noteStallControl,
} from "../attempts/note-stall-press";
import { noteChallengeClick } from "../attempts/note-challenge-press";
import { observedAttachmentLifecycle } from "../attachments/upload-state";

/** A send the page refused counts towards the same-screen attempts. */
export function noteRefusedSubmit(
  run: ApplyRun,
  input: {
    proposal: Extract<
      ApplyProposal,
      {
        tool:
          | "observe"
          | "inspect_pickers"
          | "read_text"
          | "navigate"
          | "follow_link"
          | "click"
          | "type"
          | "select"
          | "set_checkbox"
          | "upload"
          | "scroll"
          | "wait"
          | "go_back"
          | "submit_application";
      }
    >;
    before: ApplyFormObservation;
    outcome: Extract<ApplyExecutionOutcome, { kind: "refused" }>;
  },
) {
  const { proposal, before, outcome } = input;
  if (
    proposal.tool === "submit_application" &&
    isTrackedFormPage(run, before)
  ) {
    const target = [
      ...before.actions,
      ...before.clickables,
      ...before.links,
    ].find((entry) => entry.ref === proposal.ref);
    noteStallSubmitRefusal(run.interactionLoops, {
      screen: tabScreenKey(run, before),
      before,
      after: isTrackedFormPage(run, outcome.observation)
        ? outcome.observation
        : null,
      tool: "submit_application",
      ref: proposal.ref,
      label: target?.label,
      reason: outcome.reason,
    });
  }
}

/** What one upload tried and what the site said about it. */
export function recordUploadAttempt(
  run: ApplyRun,
  input: {
    outcome: Extract<
      ApplyExecutionOutcome,
      {
        kind:
          | "observed"
          | "read"
          | "filled"
          | "attached"
          | "moved"
          | "refused"
          | "ready_to_send";
      }
    >;
    before: ApplyFormObservation;
    proposal: Extract<ApplyProposal, { tool: "upload" }>;
    content: string;
    onUploadAttempt: ((attempt: UploadAttemptRecord) => void) | undefined;
  },
) {
  const { outcome, before, proposal, content, onUploadAttempt } = input;
  const boundRef =
    outcome.kind === "attached" ? outcome.attachedControlRef : undefined;
  const original =
    before.controls.find((control) => control.ref === proposal.ref) ??
    (boundRef
      ? before.controls.find(
          (control) => control.kind === "file" && control.ref === boundRef,
        )
      : undefined);
  const current = currentUploadControl(outcome.observation, original);
  const selectedName =
    outcome.kind === "attached"
      ? outcome.attachment.fileName.toLowerCase()
      : undefined;
  const requestOutcome = selectedName
    ? outcome.observation.uploads
        ?.filter((upload) => upload.fileName.toLowerCase() === selectedName)
        .at(-1)
    : undefined;
  const targetLabel =
    (original ? questionPrompt(original) : undefined) ??
    [...before.actions, ...before.clickables, ...before.links]
      .find((entry) => entry.ref === proposal.ref)
      ?.label.trim() ??
    proposal.ref;
  const attempt: UploadAttemptRecord = {
    field: targetLabel,
    ref: proposal.ref,
    fileInputRef: original?.ref,
    currentFileInputRef: current?.ref,
    documentId: proposal.documentId,
    method: proposal.method ?? "input",
    result: content,
    siteMessage: current?.upload?.error,
    pending:
      outcome.kind === "attached" &&
      observedAttachmentLifecycle(
        outcome.observation,
        outcome.attachment.fileName,
        current,
      ).uploadStatus === "pending",
    network: current?.upload?.network ?? requestOutcome?.network,
    requests: current?.upload?.requests,
  };
  onUploadAttempt?.(attempt);
  if (!auxiliaryTab(run, before) && !auxiliaryTab(run, outcome.observation)) {
    const screen = screenKey(before);
    const history = run.uploadAttempts.get(screen) ?? [];
    history.push(attempt);
    run.uploadAttempts.set(screen, history);
    note(run, `Upload result on ${screen}: ${JSON.stringify(attempt)}`);
  }
}

/** Note the page's upload facts when they changed. */
export function noteUploadFacts(
  run: ApplyRun,
  outcome: Extract<
    ApplyExecutionOutcome,
    {
      kind:
        | "observed"
        | "read"
        | "filled"
        | "attached"
        | "moved"
        | "refused"
        | "ready_to_send";
    }
  >,
  proposal: Extract<
    ApplyProposal,
    {
      tool:
        | "observe"
        | "inspect_pickers"
        | "read_text"
        | "navigate"
        | "follow_link"
        | "click"
        | "type"
        | "select"
        | "set_checkbox"
        | "upload"
        | "scroll"
        | "wait"
        | "go_back"
        | "submit_application";
    }
  >,
) {
  const uploadFacts = outcome.observation.controls
    .filter((c) => c.upload)
    .map((c) => ({ field: questionPrompt(c), ...c.upload }));
  if (!auxiliaryTab(run, outcome.observation)) {
    if (uploadFacts.length) {
      const serialized = JSON.stringify(uploadFacts);
      const signature = `${screenKey(outcome.observation)}|${serialized}`;
      if (
        proposal.tool === "upload" ||
        signature !== run.lastUploadFactsSignature
      ) {
        run.lastUploadFactsSignature = signature;
        note(run, `Upload facts: ${serialized}`);
      }
    } else {
      run.lastUploadFactsSignature = null;
    }
  }
}

/** What a click did, for the facts about attempts on the same screen. */
export function recordClickAttempt(
  run: ApplyRun,
  input: {
    before: ApplyFormObservation;
    proposal: Extract<ApplyProposal, { tool: "click" }>;
    outcome: Extract<ApplyExecutionOutcome, { kind: "moved" | "refused" }>;
    content: string;
  },
) {
  const { before, proposal, outcome, content } = input;
  const clicked = [
    ...before.controls,
    ...before.actions,
    ...before.links,
    ...before.clickables,
  ].find((entry) => entry.ref === proposal.ref);
  noteChallengeClick(
    run.challengeAttempts,
    tabScreenKey(run, before),
    tabScreenKey(run, outcome.observation),
    before,
    {
      ref: proposal.ref,
      label: clicked?.label,
      frameOrigin: clicked?.frame?.origin,
      disabled: clicked && "disabled" in clicked ? clicked.disabled : undefined,
    },
    outcome.clickFacts,
    isTrackedFormPage(run, outcome.observation) ? outcome.observation : null,
    {
      refused: outcome.kind === "refused",
      reason: outcome.kind === "refused" ? outcome.reason : undefined,
    },
  );
  noteStallClick(run.interactionLoops, {
    beforeScreen: tabScreenKey(run, before),
    afterScreen: tabScreenKey(run, outcome.observation),
    before,
    after: isTrackedFormPage(run, outcome.observation)
      ? outcome.observation
      : null,
    ref: proposal.ref,
    label: clicked?.label,
    refused: outcome.kind === "refused",
    reason: outcome.kind === "refused" ? outcome.reason : undefined,
    clickFacts: outcome.clickFacts,
  });
  if (outcome.kind === "refused") {
    noteStallSubmitRefusal(run.interactionLoops, {
      screen: tabScreenKey(run, before),
      before,
      after: isTrackedFormPage(run, outcome.observation)
        ? outcome.observation
        : null,
      tool: "click",
      ref: proposal.ref,
      label: clicked?.label,
      kind: clicked && "kind" in clicked ? clicked.kind : undefined,
      reason: outcome.reason,
    });
  } else if (outcome.clickFacts?.requestsAfterClick?.length) {
    noteChallengeRejection(run.challengeAttempts, {
      screen: tabScreenKey(run, before),
      before,
      after: isTrackedFormPage(run, outcome.observation)
        ? outcome.observation
        : null,
      label: clicked?.label ?? proposal.ref,
      outcome: null,
      detail: content,
      requests: outcome.clickFacts.requestsAfterClick,
    });
  }
}

/** What a field write, a scroll, a wait or a fresh look did, for the same facts. */
export function recordOtherAttempt(
  run: ApplyRun,
  input: {
    deferredFill: boolean;
    proposal: Extract<
      ApplyProposal,
      {
        tool:
          | "observe"
          | "inspect_pickers"
          | "read_text"
          | "navigate"
          | "follow_link"
          | "click"
          | "type"
          | "select"
          | "set_checkbox"
          | "upload"
          | "scroll"
          | "wait"
          | "go_back"
          | "submit_application";
      }
    >;
    outcome: Extract<
      ApplyExecutionOutcome,
      {
        kind:
          | "observed"
          | "read"
          | "filled"
          | "attached"
          | "moved"
          | "refused"
          | "ready_to_send";
      }
    >;
    before: ApplyFormObservation;
  },
) {
  const { deferredFill, proposal, outcome, before } = input;
  if (
    !deferredFill &&
    (proposal.tool === "type" ||
      proposal.tool === "select" ||
      proposal.tool === "set_checkbox") &&
    (outcome.kind === "filled" || outcome.kind === "refused") &&
    isTrackedFormPage(run, before)
  ) {
    const targetControl = before.controls.find(
      (control) => control.ref === proposal.ref,
    );
    noteStallControl(run.interactionLoops, {
      beforeScreen: tabScreenKey(run, before),
      afterScreen: tabScreenKey(run, outcome.observation),
      tool: proposal.tool,
      before,
      after: isTrackedFormPage(run, outcome.observation)
        ? outcome.observation
        : null,
      ref: proposal.ref,
      label: targetControl?.label,
      refused: outcome.kind === "refused",
      reason: outcome.kind === "refused" ? outcome.reason : undefined,
    });
  }
  if (
    proposal.tool === "scroll" &&
    outcome.kind === "moved" &&
    isTrackedFormPage(run, before)
  ) {
    forgetChallengeViewport(run.challengeAttempts, tabScreenKey(run, before));
    forgetStallViewport(run.interactionLoops, tabScreenKey(run, before));
  }
  if (
    proposal.tool === "wait" &&
    outcome.kind === "moved" &&
    isTrackedFormPage(run, before)
  ) {
    noteChallengeWait(
      run.challengeAttempts,
      tabScreenKey(run, before),
      tabScreenKey(run, outcome.observation),
      proposal.milliseconds,
      isTrackedFormPage(run, outcome.observation) ? outcome.observation : null,
    );
    noteStallWait(
      run.interactionLoops,
      tabScreenKey(run, before),
      tabScreenKey(run, outcome.observation),
      "wait",
      before,
      isTrackedFormPage(run, outcome.observation) ? outcome.observation : null,
    );
  }
  if (
    proposal.tool === "observe" &&
    outcome.kind === "observed" &&
    isTrackedFormPage(run, before)
  ) {
    noteStallWait(
      run.interactionLoops,
      tabScreenKey(run, before),
      tabScreenKey(run, outcome.observation),
      "observe",
      before,
      isTrackedFormPage(run, outcome.observation) ? outcome.observation : null,
    );
  }
}
