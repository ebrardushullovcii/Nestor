import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import type { ApplyRun } from "../run/apply-run";
import { isPromotableEmployerAuxTab, parseHttpUrl } from "../tabs/helper-tabs";
import type { ApplyFormObservation } from "../../page/page-types";
import { auxiliaryTab } from "../../page/page-view";

export function safeSendReportPageUrl(
  run: ApplyRun,
  sendCallId: string,
  observation: ApplyFormObservation | null,
  preCloseSafePageUrl?: string | null,
): string | null {
  const press = run.pressedSends.get(sendCallId);
  if (press?.url) {
    // Allow explicit mailbox-compose presses on recognized mailbox hosts
    // (whose durable destination is sanitized by the service), while never
    // leaking a private tab that redirected to an unrecognized host.
    const redirectedPrivateTab = Boolean(
      (press.privateTab ||
        (press.tabId && run.privateAuxiliaryTabs.has(press.tabId))) &&
      !isVerificationMailboxUrl(press.url),
    );
    if (!redirectedPrivateTab) return press.url;
  }
  if (preCloseSafePageUrl && !isVerificationMailboxUrl(preCloseSafePageUrl)) {
    return preCloseSafePageUrl;
  }
  if (observation) {
    const activeAux = auxiliaryTab(observation);
    if (
      (!activeAux ||
        isPromotableEmployerAuxTab(run, observation, activeAux.id)) &&
      parseHttpUrl(observation.url) &&
      !isVerificationMailboxUrl(observation.url)
    ) {
      return observation.url;
    }
  }
  const primaryUrl = run.primaryObservation?.url ?? null;
  if (
    primaryUrl &&
    parseHttpUrl(primaryUrl) &&
    !isVerificationMailboxUrl(primaryUrl)
  ) {
    return primaryUrl;
  }
  const lastSafeUrl = run.lastSafePrimaryObservation?.url ?? null;
  return lastSafeUrl && !isVerificationMailboxUrl(lastSafeUrl)
    ? lastSafeUrl
    : null;
}

export function saveInvestigation(
  run: ApplyRun,
  entry: ApplyRun["investigations"][number],
) {
  if (
    !run.investigations.some(
      ({ channel, result, observedPage }) =>
        channel === entry.channel &&
        result === entry.result &&
        observedPage?.origin === entry.observedPage?.origin &&
        observedPage?.safePath === entry.observedPage?.safePath,
    )
  )
    run.investigations.push(entry);
}
