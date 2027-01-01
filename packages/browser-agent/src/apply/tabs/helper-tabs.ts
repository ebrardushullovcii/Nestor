import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import { screenKey } from "../form-state/form-replay";
import { resolveAuxiliaryTabPrivacy } from "./tab-attachments";
import type { ApplyRun } from "../run/apply-run";
import { hasApplicantEmployerFormWork } from "./employer-tabs";
import type { ApplyFormObservation } from "../../page/page-types";
import {
  createAuxiliaryTabFormState,
  type AuxiliaryTabFormState,
} from "./review-form";
import { auxiliaryTab } from "../../page/page-view";

export function getOrCreateAuxTabForm(
  run: ApplyRun,
  tabId: string,
): AuxiliaryTabFormState {
  let state = run.auxiliaryTabForms.get(tabId);
  if (!state) {
    state = createAuxiliaryTabFormState(tabId);
    run.auxiliaryTabForms.set(tabId, state);
  }
  return state;
}

export function isPrivateAuxTab(
  run: ApplyRun,
  observation: ApplyFormObservation,
  tabId: string,
): boolean {
  return (
    isVerificationMailboxUrl(observation.url) ||
    run.privateAuxiliaryTabs.has(tabId)
  );
}

export function isTrackedEmployerAuxTab(
  run: ApplyRun,
  observation: ApplyFormObservation,
  tabId: string,
): boolean {
  return (
    !isPrivateAuxTab(run, observation, tabId) &&
    run.employerBoundAuxiliaryTabs.has(tabId)
  );
}

export function isPromotableEmployerAuxTab(
  run: ApplyRun,
  observation: ApplyFormObservation,
  tabId: string,
): boolean {
  if (isPrivateAuxTab(run, observation, tabId)) return false;
  if (run.employerBoundAuxiliaryTabs.has(tabId)) return true;
  const hasUploadedAttachment = [...run.reviewAttachments.keys()].some(
    (key) => {
      const attempt = run.attemptedAttachments.get(key);
      return attempt?.auxiliaryTabId === tabId && !attempt.privateMailbox;
    },
  );
  return hasApplicantEmployerFormWork(
    observation,
    run.auxiliaryTabForms.get(tabId),
    { hasUploadedAttachment },
  );
}

export function promoteEmployerAuxTab(
  run: ApplyRun,
  observation: ApplyFormObservation,
  tabId: string,
): boolean {
  if (!isPromotableEmployerAuxTab(run, observation, tabId)) return false;
  run.employerBoundAuxiliaryTabs.add(tabId);
  return true;
}

export function tabScreenKey(observation: ApplyFormObservation): string {
  const auxId = auxiliaryTab(observation)?.id;
  return auxId
    ? `tab:${auxId}|${screenKey(observation)}`
    : screenKey(observation);
}

export function isTrackedFormPage(
  run: ApplyRun,
  observation: ApplyFormObservation | null,
): observation is ApplyFormObservation {
  if (!observation) return false;
  const aux = auxiliaryTab(observation);
  return !aux || isTrackedEmployerAuxTab(run, observation, aux.id);
}

export function parseHttpUrl(value: string | null | undefined): URL | null {
  const parsed = URL.parse(value ?? "");
  return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:")
    ? parsed
    : null;
}

export function primaryCandidateUrls(
  run: ApplyRun,
  observation: ApplyFormObservation,
) {
  return [
    run.primaryObservation?.url,
    run.lastSafePrimaryObservation?.url,
    observation.tabs?.find((tab) => tab.primary)?.url,
    run.config.application.startingUrl,
  ];
}

export function auxiliaryPrivacy(
  run: ApplyRun,
  observation: ApplyFormObservation,
  tabId: string,
) {
  return resolveAuxiliaryTabPrivacy({
    observation,
    tabId,
    privateAuxiliaryTabs: run.privateAuxiliaryTabs,
    primaryCandidateUrls: primaryCandidateUrls(run, observation),
  });
}
