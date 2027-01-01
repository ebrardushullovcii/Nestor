import { safePageUrl } from "./send-evidence";
import { screenKey } from "../form-state/form-replay";
import { buildAttachmentStateFact } from "../attachments/attachment-facts";
import type { ApplyRun } from "../run/apply-run";
import { fieldKeyFor } from "../form-state/field-keys";
import {
  auxiliaryTab,
  isTrackedEmployerAuxTab,
  tabScreenKey,
} from "../tabs/helper-tabs";
import { currentScreenResets } from "../attachments/run-attachments";
import {
  pressControls,
  isSendControl,
  observedVerificationForm,
} from "./verification-form";
import { challengeFact } from "../attempts/challenge-state";
import { stallFact } from "../attempts/stall-fact";

export function unresolvedSendsFact(run: ApplyRun): string {
  const open = [...run.pressedSends].filter(
    ([id]) => !run.recordedSends.has(id),
  );
  const verifying = [...run.sendDecisions].filter(([id, outcome]) => {
    const press = run.pressedSends.get(id);
    return (
      press &&
      (outcome === "waiting" ||
        (outcome === "uncertain" &&
          run.primaryObservation &&
          observedVerificationForm(run, run.primaryObservation, press)))
    );
  });
  const verifyingIds = new Set(verifying.map(([verifyingId]) => verifyingId));
  const uncertainIds = [
    ...[...run.sendDecisions]
      .filter(
        ([id, outcome]) =>
          outcome === "uncertain" &&
          run.recordedSends.has(id) &&
          !verifyingIds.has(id),
      )
      .map(([id]) => id),
    ...[...run.priorUncertainIds].filter(
      (id) => !run.sendDecisions.has(id) && !verifyingIds.has(id),
    ),
  ];
  if (run.receiptOnly) {
    const stillOpen = uncertainIds.filter((id) => !run.sendDecisions.has(id));
    if (!stillOpen.length) return "";
    const ids = stillOpen.map((id) => `sendCallId=${id}`).join(", ");
    return `Send ledger: ${ids} still needs a receipt check. Record each source with record_send_investigation and each outcome with record_send_outcome (confirmed, failed, or uncertain). Finish without sending or retrying the application.`;
  }
  return [
    ...verifying.map(([id, outcome]) => {
      const press = run.pressedSends.get(id)!;
      const status =
        outcome === "waiting"
          ? "is waiting for verification"
          : "is uncertain with an open verification step";
      return `Send ledger: sendCallId=${id} ${status} on ${safePageUrl(press.verificationForm?.url ?? press.url) ?? "the application form"}. A verification or resubmit press on this form continues this same sendCallId. Record its outcome with that ID.`;
    }),
    ...(open.length
      ? [
          `Send ledger: these send calls have no outcome you recorded yet: ${open.map(([id, press]) => `sendCallId=${id} (pressed ${press.at} on ${safePageUrl(press.url) ?? "an unknown page"})`).join("; ")}. Record what each one did with record_send_outcome before a new submit_application decision.`,
        ]
      : []),
    ...(uncertainIds.length
      ? [
          `Send ledger: ${uncertainIds.map((id) => `sendCallId=${id}`).join(", ")} remains uncertain. Check the employer site or mailbox for this posting and call record_send_outcome (confirmed or failed) on each uncertain sendCallId before a new submit_application decision.`,
        ]
      : []),
  ].join("\n");
}

export function sendOutcomeBuckets(run: ApplyRun) {
  const confirmedIds: string[] = [];
  const failedIds: string[] = [];
  const uncertainIds: string[] = [];
  const waitingIds: string[] = [];
  for (const [id, outcome] of run.sendDecisions) {
    if (outcome === "submitted") confirmedIds.push(id);
    else if (outcome === "failed") failedIds.push(id);
    else if (outcome === "waiting") waitingIds.push(id);
    else if (outcome === "uncertain") uncertainIds.push(id);
  }
  return { confirmedIds, failedIds, uncertainIds, waitingIds };
}

export function attemptSendSummaryFact(run: ApplyRun): string {
  const { confirmedIds, failedIds, uncertainIds, waitingIds } =
    sendOutcomeBuckets(run);
  const currentScreen =
    run.page && !auxiliaryTab(run, run.page) ? screenKey(run.page) : null;
  const screenResets = currentScreenResets(run);
  const screenStatuses = currentScreen
    ? (run.screenUploadStatuses.get(currentScreen) ?? [])
    : [];
  const rejections: string[] = [];
  const sendPressHttpErrors: string[] = [];
  const transportFailureEntries: string[] = [];
  const draftMutationEntries: string[] = [];

  for (const id of failedIds) {
    const refusal = run.failedSends.get(id);
    const evidence = run.sendNetworkEvidence.get(id);
    const details = [
      ...(evidence?.finalSubmitHttpErrors.length
        ? [evidence.finalSubmitHttpErrors.join("; ")]
        : []),
      ...(refusal?.evidence ? [refusal.evidence] : []),
    ];
    rejections.push(details.length ? `${id}: ${details.join(" — ")}` : id);
  }
  for (const [id, evidence] of run.sendNetworkEvidence) {
    const decision = run.sendDecisions.get(id);
    // Confirmed sends are settled and never labeled unsettled or rejected.
    if (decision === "submitted") continue;
    const stateTag =
      decision === "failed"
        ? " (failed)"
        : decision === "waiting"
          ? " (waiting)"
          : " (unsettled)";
    if (decision !== "failed" && evidence.finalSubmitHttpErrors.length) {
      sendPressHttpErrors.push(
        `${id}${stateTag}: ${evidence.finalSubmitHttpErrors.join("; ")}`,
      );
    }
    if (evidence.transportFailures.length) {
      transportFailureEntries.push(
        `${id}${stateTag}: ${evidence.transportFailures.join("; ")}`,
      );
    }
    if (evidence.draftFieldErrors.length) {
      draftMutationEntries.push(
        `${id}${stateTag}: ${evidence.draftFieldErrors.join("; ")}`,
      );
    }
  }

  if (
    confirmedIds.length === 0 &&
    failedIds.length === 0 &&
    uncertainIds.length === 0 &&
    waitingIds.length === 0 &&
    screenResets.length === 0 &&
    screenStatuses.length === 0 &&
    rejections.length === 0 &&
    sendPressHttpErrors.length === 0 &&
    transportFailureEntries.length === 0 &&
    draftMutationEntries.length === 0
  )
    return "";
  const counts = [
    ...(confirmedIds.length ? [`${confirmedIds.length} confirmed`] : []),
    `${failedIds.length} failed`,
    `${uncertainIds.length} uncertain`,
    ...(waitingIds.length ? [`${waitingIds.length} waiting`] : []),
  ].join(", ");
  const sendPressHttpNote = sendPressHttpErrors.length
    ? ` HTTP errors observed during send press (unverified whether final submit or draft): ${sendPressHttpErrors.join(" | ")}.`
    : "";
  const transportNote = transportFailureEntries.length
    ? ` Transport failures: ${transportFailureEntries.join(" | ")}.`
    : "";
  const draftNote = draftMutationEntries.length
    ? ` Draft/non-final mutation errors (not final submit): ${draftMutationEntries.join(" | ")}.`
    : "";
  const resetNote = screenResets.length
    ? ` Upload resets observed on this screen: ${screenResets.length} (${[...new Set(screenResets.map((reset) => `${reset.field}: ${reset.fileName}`))].join(", ")} cleared after being attached).`
    : "";
  const statusNote = screenStatuses.length
    ? ` Upload status on this screen: ${screenStatuses.map((entry) => `${entry.field}: ${entry.fileName} (${entry.status}${entry.error ? `: ${entry.error}` : ""})`).join(", ")}.`
    : "";
  const priorOriginNote =
    run.priorOriginFailedSends > 0 && failedIds.length > 0
      ? ` Earlier attempts on this origin also recorded ${run.priorOriginFailedSends} unsuccessful ${run.priorOriginFailedSends === 1 ? "send" : "sends"}.`
      : "";
  return `Send ledger summary (this attempt): ${counts}.${rejections.length ? ` Rejections: ${rejections.join(" | ")}.` : ""}${sendPressHttpNote}${transportNote}${draftNote}${resetNote}${statusNote}${priorOriginNote}`;
}

export function actionLineageFact(run: ApplyRun): string {
  const activeAux = run.page ? auxiliaryTab(run, run.page) : undefined;
  const isUnboundOrPrivateAux = Boolean(
    run.page &&
    activeAux &&
    !isTrackedEmployerAuxTab(run, run.page, activeAux.id),
  );
  const primaryPage = run.page && !activeAux ? run.page : null;
  const currentWriteScreen =
    run.page && !isUnboundOrPrivateAux ? tabScreenKey(run, run.page) : null;
  const uploads = primaryPage
    ? run.uploadAttempts.get(screenKey(primaryPage))
    : undefined;
  const summary = attemptSendSummaryFact(run);
  const attachmentFact = buildAttachmentStateFact({
    observation: run.page,
    ...(activeAux ? { activeTabId: activeAux.id } : {}),
    ...(isUnboundOrPrivateAux ? { privateAuxiliaryTab: true } : {}),
    reviewAttachments: run.reviewAttachments,
    attemptedAttachments: run.attemptedAttachments,
    screenUploadStatuses: run.screenUploadStatuses,
    fieldKeyFor: (...args) => fieldKeyFor(run, ...args),
  });
  return [
    summary,
    attachmentFact,
    currentWriteScreen ? run.fieldWrites.fact(currentWriteScreen) : "",
    currentWriteScreen
      ? challengeFact(run.challengeAttempts, currentWriteScreen)
      : "",
    currentWriteScreen
      ? stallFact(run.interactionLoops, currentWriteScreen)
      : "",
    ...[...run.failedSends.keys()].map((id) => failedSendFact(run, id)),
    ...(uploads
      ? [
          `Upload results on this screen, in action order (data): ${JSON.stringify(uploads)}`,
        ]
      : []),
  ]
    .filter(Boolean)
    .join("\n");
}

export function failedSendFact(run: ApplyRun, id: string): string {
  const refusal = run.failedSends.get(id);
  if (!refusal) return "";
  const press = run.pressedSends.get(id);
  const sameForm =
    press &&
    run.primaryObservation &&
    safePageUrl(run.primaryObservation.url) === refusal.pageUrl &&
    pressControls(run, run.primaryObservation).some(
      (control) =>
        control.visible && isSendControl(run, control, press.control),
    );
  return `Send ledger: sendCallId=${id} failed on ${refusal.pageUrl ?? "the application form"}.${sameForm ? " The current page still shows the same form and send control." : ""} Recorded evidence: ${refusal.evidence}`;
}
