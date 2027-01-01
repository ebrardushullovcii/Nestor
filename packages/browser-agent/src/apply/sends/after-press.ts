import {
  safePageUrl,
  sendEvidenceKey,
  sendEvidencePage,
} from "../send-page-evidence";
import {
  traceEvent,
  traceSafe,
  isVerificationMailboxUrl,
} from "@nestor/core/run-trace";
import {
  describeBrowserError,
  type ApplicationAfterPressObservation,
} from "@nestor/contracts";
import {
  compactResponseText,
  MAX_REPLAY_RESPONSE_TEXT_CHARS,
} from "../response-text";
import type { ApplyFormObservation } from "../types";
import { formatSendRequestProblem } from "../send-request-evidence";
import type { RecordedSendPress } from "../run/run-records";
import type { ApplyRun } from "../run/apply-run";
import {
  auxiliaryTab,
  isPrivateAuxTab,
  parseHttpUrl,
} from "../tabs/helper-tabs";
import { pressControls, isSendControl } from "./verification-form";

// Which page may hold this send's result: the tab it was pressed in, or the
// employer's page in another tab (a confirmation popup, or the main tab
// after a popup form closed). Never a mailbox or an unrelated site.
export function sendEvidenceTab(
  run: ApplyRun,
  press: RecordedSendPress,
  observation: ApplyFormObservation | null,
): "same" | "other" | null {
  if (!observation) return "same";
  if (isVerificationMailboxUrl(observation.url)) return null;
  const aux = auxiliaryTab(run, observation);
  if (!aux) return press.tabId ? "other" : "same";
  if (isPrivateAuxTab(run, observation, aux.id)) return null;
  if (press.tabId === aux.id) return "same";
  // Any readable tab counts as employer-bound once seen, so match the host.
  const pressHost = URL.parse(
    press.control.frame?.origin ?? press.url ?? "",
  )?.hostname;
  const pageHost = parseHttpUrl(run, observation.url)?.hostname;
  return pressHost &&
    pageHost &&
    (pageHost === pressHost ||
      pageHost.endsWith(`.${pressHost}`) ||
      pressHost.endsWith(`.${pageHost}`))
    ? "other"
    : null;
}

export function saveAfterPress(
  run: ApplyRun,
  sendCallId: string,
  tool: ApplicationAfterPressObservation["tool"],
  requests: ApplicationAfterPressObservation["requests"],
  observation: ApplyFormObservation | null,
) {
  const press = run.pressedSends.get(sendCallId);
  if (!press) return;
  const pageTab = sendEvidenceTab(run, press, observation);
  if (pageTab === null) return;
  const origin = URL.parse(press.control.frame?.origin ?? press.url ?? "");
  const safeText = (value: string) => String(traceSafe(value));
  // Another tab cannot say whether the pressed form still shows its control.
  const sendControlPresent =
    observation && pageTab === "same"
      ? safePageUrl(observation.url) === safePageUrl(press.url) &&
        pressControls(run, observation).some((control) =>
          isSendControl(run, control, press.control),
        )
      : null;
  const facts: ApplicationAfterPressObservation = {
    tool,
    requests: origin
      ? requests
          .filter(
            (request) =>
              origin.host === request.host &&
              !["GET", "HEAD", "OPTIONS"].includes(request.method),
          )
          .map(({ path, responseText, failure, ...request }) => {
            const compactedResponse =
              responseText === undefined
                ? undefined
                : compactResponseText(responseText, undefined, {
                    maxChars: MAX_REPLAY_RESPONSE_TEXT_CHARS,
                  });
            return {
              ...request,
              path: safeText(origin.origin + path).slice(origin.origin.length),
              failure: failure === null ? null : safeText(failure),
              ...(compactedResponse === undefined
                ? {}
                : { responseText: compactedResponse }),
            };
          })
      : [],
    headings: observation?.headings.map(({ text }) => safeText(text)) ?? null,
    sendControlPresent,
    ...(observation ? sendEvidencePage(observation, pageTab) : {}),
  };
  const currentOutcome = run.sendDecisions.get(sendCallId);
  if (currentOutcome !== "submitted" && currentOutcome !== "failed") {
    const existing = run.sendNetworkEvidence.get(sendCallId) ?? {
      finalSubmitHttpErrors: [],
      transportFailures: [],
      draftFieldErrors: [],
    };
    const finalSubmitHttpErrors = [...existing.finalSubmitHttpErrors];
    const transportFailures = [...existing.transportFailures];
    const draftFieldErrors = [...existing.draftFieldErrors];
    let changed = false;
    for (const request of facts.requests) {
      const hasHttpError = request.status !== null && request.status >= 400;
      const hasTransportFailure = request.failure !== null;
      if (!hasHttpError && !hasTransportFailure) continue;
      const formatted = formatSendRequestProblem(request);
      if (request.sourceAction !== undefined) {
        draftFieldErrors.push(`${request.sourceAction}: ${formatted}`);
        changed = true;
      } else if (hasTransportFailure) {
        transportFailures.push(formatted);
        changed = true;
      } else if (request.finalSubmit) {
        finalSubmitHttpErrors.push(formatted);
        changed = true;
      } else {
        draftFieldErrors.push(formatted);
        changed = true;
      }
    }
    if (changed) {
      run.sendNetworkEvidence.set(sendCallId, {
        finalSubmitHttpErrors: [...new Set(finalSubmitHttpErrors)],
        transportFailures: [...new Set(transportFailures)],
        draftFieldErrors: [...new Set(draftFieldErrors)],
      });
    }
  }
  if (observation) {
    const key = sendEvidenceKey(facts);
    if (tool === "observe" && run.sendEvidenceSeen.get(sendCallId) === key)
      return facts;
    run.sendEvidenceSeen.set(sendCallId, key);
  }
  run.input.saveSendObservation?.(sendCallId, facts);
  return facts;
}

// A site can show its result after the press read: a delayed redirect, a
// processing page that settles, an optional follow-up step, or a
// confirmation in a tab the press opened. While a send this run pressed is
// still open, keep each new read of the employer page with that send.
export function saveOpenSendPages(
  run: ApplyRun,
  observation: ApplyFormObservation,
) {
  for (const [sendCallId, press] of run.pressedSends) {
    const decision = run.sendDecisions.get(sendCallId);
    if (decision === "submitted" || decision === "failed") continue;
    if (sendEvidenceTab(run, press, observation) === null) continue;
    try {
      saveAfterPress(run, sendCallId, "observe", [], observation);
    } catch (error) {
      traceEvent("apply_send_page_observation_failed", {
        sendCallId,
        error: traceSafe(
          describeBrowserError(error, "Saving the send page failed."),
        ),
      });
    }
  }
}
