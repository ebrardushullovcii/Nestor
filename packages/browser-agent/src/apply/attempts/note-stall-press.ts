import { pushEvent } from "./attempt-history";
import type {
  ApplyWriteResult,
  SubmissionActionRequest,
} from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import type { InteractionLoopLedger } from "./stall-state";
import {
  createEmptyState,
  ensure,
  classifyNoProgress,
  bumpTarget,
  MAX_FAILED_SEND_HISTORY,
} from "./stall-state";
import {
  STALE_OR_MISSING_CONTROL_PATTERN,
  SUBMIT_CONTROL_LABEL_PATTERN,
  compactText,
  hasSendControlVisible,
  summarizeSubmitRequests,
  sameStep,
  validationErrorsChanged,
  normalizeTrackableUrl,
  formProgressFingerprint,
} from "./stall-page";
import type { ApplyFormObservation } from "../../page/page-types";

export function noteStallSubmit(
  ledger: InteractionLoopLedger,
  input: {
    beforeScreen: string;
    afterScreen: string;
    before: ApplyFormObservation;
    after: ApplyFormObservation | null;
    ref: string;
    label: string;
    formOrigin?: string | null | undefined;
    outcome: "submitted" | "outcome_uncertain" | "not_submitted" | null;
    content: string;
    requestsAfterClick?: readonly SubmissionActionRequest[] | undefined;
    sendControlPresent?: boolean | null | undefined;
    browserPressIssued?: boolean | undefined;
  },
): void {
  const urlChanged =
    input.beforeScreen !== input.afterScreen ||
    (input.after !== null &&
      sanitizeRecordedUrl(input.before.url) !==
        sanitizeRecordedUrl(input.after.url));
  const stepChanged =
    input.after !== null && !sameStep(input.before, input.after);
  const state = ensure(
    ledger,
    input.beforeScreen,
    urlChanged ? null : (input.after ?? input.before),
  );
  if (input.outcome === "submitted" || urlChanged || stepChanged) {
    state.submit = createEmptyState(
      ledger,
      sanitizeRecordedUrl(input.after?.url ?? input.before.url) ?? null,
    ).submit;
    return;
  }

  // Application-layer preparation failures before any browser press stay
  // in app recovery (ADR 0079), never recorded as stale/missing site controls.
  if (input.browserPressIssued === false) return;

  const submit = state.submit;
  const label = input.label.trim() || input.ref;
  submit.lastControlLabel = label;
  submit.lastControlRef = input.ref;
  submit.totalAttempts += 1;
  submit.sendControlStillVisible =
    input.sendControlPresent ??
    hasSendControlVisible(input.after, input.ref, label);

  const isStaleOrRefused =
    (input.outcome === null || input.outcome === "not_submitted") &&
    STALE_OR_MISSING_CONTROL_PATTERN.test(input.content);

  if (isStaleOrRefused) {
    submit.staleOrMissingErrors += 1;
    pushEvent(
      submit.recentEvents,
      `submit_application ${input.ref} ("${label}") -> ${compactText(input.content)}`,
    );
    return;
  }

  const { employerPostRequests, otherRequests } = summarizeSubmitRequests(
    input.requestsAfterClick ?? [],
    input.before.origin,
    input.formOrigin ?? null,
  );
  submit.employerPostRequestsObserved += employerPostRequests;
  submit.otherRequestsObserved += otherRequests;

  const hasNewValidationError = validationErrorsChanged(
    input.before,
    input.after,
  );
  const signatureUnchanged =
    input.after !== null && input.before.signature === input.after.signature;
  if (hasNewValidationError) {
    pushEvent(
      submit.recentEvents,
      `submit_application ${input.ref} ("${label}") -> validation errors changed`,
    );
    return;
  }
  if (signatureUnchanged && employerPostRequests === 0) {
    submit.noProgressPresses += 1;
    const netPart =
      otherRequests > 0
        ? `0 employer POSTs, ${otherRequests} other ${otherRequests === 1 ? "request" : "requests"}`
        : "0 requests observed";
    pushEvent(
      submit.recentEvents,
      `submit_application ${input.ref} ("${label}") -> no URL/step/DOM progression (${netPart})`,
    );
    return;
  }
  if (signatureUnchanged && employerPostRequests > 0) {
    pushEvent(
      submit.recentEvents,
      `submit_application ${input.ref} ("${label}") -> ${employerPostRequests} employer ${employerPostRequests === 1 ? "POST" : "POSTs"} observed, page DOM unchanged`,
    );
    return;
  }
  if (!signatureUnchanged && submit.sendControlStillVisible) {
    const netPart =
      employerPostRequests > 0
        ? `${employerPostRequests} employer ${employerPostRequests === 1 ? "POST" : "POSTs"}`
        : otherRequests > 0
          ? `0 employer POSTs, ${otherRequests} other ${otherRequests === 1 ? "request" : "requests"}`
          : "0 requests observed";
    pushEvent(
      submit.recentEvents,
      `submit_application ${input.ref} ("${label}") -> DOM changed, send control still visible (${netPart})`,
    );
  }
}

export function noteStallSubmitRefusal(
  ledger: InteractionLoopLedger,
  input: {
    screen: string;
    before: ApplyFormObservation;
    after: ApplyFormObservation | null;
    tool: "submit_application" | "click";
    ref: string;
    label?: string | undefined;
    kind?: string | undefined;
    reason: string;
  },
): void {
  const label = input.label?.trim() ?? "";
  const looksLikeSubmit =
    input.tool === "submit_application" ||
    input.kind === "final" ||
    SUBMIT_CONTROL_LABEL_PATTERN.test(label);
  if (!looksLikeSubmit) return;
  if (
    input.tool === "click" &&
    !STALE_OR_MISSING_CONTROL_PATTERN.test(input.reason)
  ) {
    return;
  }
  const state = ensure(ledger, input.screen, input.after ?? input.before);
  const submit = state.submit;
  submit.lastControlLabel = label || input.ref;
  submit.lastControlRef = input.ref;
  submit.totalAttempts += 1;
  submit.staleOrMissingErrors += 1;
  submit.sendControlStillVisible = hasSendControlVisible(
    input.after ?? input.before,
    input.ref,
    label || null,
  );
  pushEvent(
    submit.recentEvents,
    `${input.tool} ${input.ref}${label ? ` ("${label}")` : ""} -> ${compactText(input.reason)}`,
  );
}

export function noteStallClick(
  ledger: InteractionLoopLedger,
  input: {
    beforeScreen: string;
    afterScreen: string;
    before: ApplyFormObservation;
    after: ApplyFormObservation | null;
    ref: string;
    label?: string | undefined;
    refused?: boolean | undefined;
    reason?: string | undefined;
    clickFacts?: ApplyWriteResult["clickFacts"] | undefined;
  },
): void {
  const urlChanged =
    input.clickFacts?.urlChanged === true ||
    input.beforeScreen !== input.afterScreen ||
    input.after === null ||
    normalizeTrackableUrl(input.before.url) !==
      normalizeTrackableUrl(input.after.url);
  if (urlChanged) return;
  const state = ensure(ledger, input.beforeScreen, input.after ?? input.before);
  const { unchanged, oscillated } = classifyNoProgress(
    state.streak,
    input.before,
    input.after,
  );
  if (!input.refused && !unchanged) return;
  const label = input.label?.trim() || input.ref;
  state.controls.unresponsiveClicks += 1;
  bumpTarget(state.controls, `click:${label.toLowerCase()}`);
  state.streak.lastFormFingerprint ??= formProgressFingerprint(
    input.after ?? input.before,
  );
  state.streak.otherNoProgressActions += 1;
  state.streak.streakActions += 1;
  if (oscillated) state.streak.signatureOscillations += 1;
  const outcome = input.refused
    ? `failed: ${compactText(input.reason || "click refused")}`
    : oscillated
      ? `DOM oscillated with no form progress${input.clickFacts?.requestsAfterClick?.length ? ` (${input.clickFacts.requestsAfterClick.length} requests)` : " (0 requests)"}`
      : `no URL/step/DOM change${input.clickFacts?.requestsAfterClick?.length ? ` (${input.clickFacts.requestsAfterClick.length} requests)` : " (0 requests)"}`;
  const evt = `click ${input.ref} ("${label}") -> ${outcome}`;
  pushEvent(state.controls.recentEvents, evt);
  pushEvent(state.streak.recentEvents, evt);
}

export function noteStallControl(
  ledger: InteractionLoopLedger,
  input: {
    beforeScreen: string;
    afterScreen: string;
    tool: "type" | "select" | "set_checkbox";
    before: ApplyFormObservation;
    after: ApplyFormObservation | null;
    ref: string;
    label?: string | undefined;
    refused: boolean;
    reason?: string | undefined;
  },
): void {
  const urlChanged =
    input.beforeScreen !== input.afterScreen || input.after === null;
  if (urlChanged) return;
  const state = ensure(ledger, input.beforeScreen, input.after ?? input.before);
  const { unchanged, oscillated } = classifyNoProgress(
    state.streak,
    input.before,
    input.after,
  );
  if (!input.refused && !unchanged) return;
  const label = input.label?.trim() || input.ref;
  if (input.refused) {
    state.controls.failedControlActions += 1;
  } else {
    state.controls.noProgressControlActions += 1;
  }
  bumpTarget(state.controls, `${input.tool}:${label.toLowerCase()}`);
  state.streak.lastFormFingerprint ??= formProgressFingerprint(
    input.after ?? input.before,
  );
  state.streak.otherNoProgressActions += 1;
  state.streak.streakActions += 1;
  if (oscillated) state.streak.signatureOscillations += 1;
  const evt = `${input.tool} ${input.ref} ("${label}") -> ${input.refused ? compactText(input.reason || "refused") : oscillated ? "DOM oscillated with no form progress" : "value/DOM unchanged"}`;
  pushEvent(state.controls.recentEvents, evt);
  pushEvent(state.streak.recentEvents, evt);
}

export function noteFailedSend(
  ledger: InteractionLoopLedger,
  input: {
    sendCallId: string;
    formUrl?: string | null | undefined;
    currentUrl?: string | null | undefined;
    evidence?: string | undefined;
  },
): void {
  const id = input.sendCallId.trim();
  if (!id || ledger.failedSends.seenIds.has(id)) return;
  ledger.failedSends.seenIds.add(id);
  ledger.failedSends.entries.push({
    sendCallId: id,
    formUrl: normalizeTrackableUrl(input.formUrl),
    currentUrl: normalizeTrackableUrl(input.currentUrl),
    evidence: compactText(input.evidence ?? "", 180),
  });
  if (ledger.failedSends.entries.length > MAX_FAILED_SEND_HISTORY) {
    ledger.failedSends.entries.splice(
      0,
      ledger.failedSends.entries.length - MAX_FAILED_SEND_HISTORY,
    );
  }
}
