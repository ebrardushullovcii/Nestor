import { withNavigationLiveness } from "../page/browser-navigation";
import { withBrowserReadLiveness } from "../page/browser-read-liveness";
import {
  describeBrowserError,
  SubmissionFinalControlIdentitySchema,
  SubmissionObservationIdentitySchema,
  type SubmissionFinalControlIdentity,
} from "@nestor/contracts";
import type { Page } from "playwright";
import { watchPagePress } from "../requests/page-press-facts";
import {
  armPressReceipt,
  describePressReceipt,
  type PressReceipt,
} from "../requests/press-receipt";
import { clickPresent } from "../controls/present-control";
import { readVisibleText } from "../page/visible-page-text";

import { actionLocator } from "../page-mechanics/actions/locators";
import type {
  ApplicationFormObservation,
  ApplicationFinalActionResult,
  ExecuteExactlyOneFinalActionInput,
  ApplicationSafePageUrl,
  ApplicationFinalControl,
  ApplicationFinalActionBlockReason,
  ApplicationExternalActionFacts,
} from "../shared/submission-types";
import { readSafePageUrl } from "./submission-hands/observation";
import {
  finalActionTargets,
  actionKey,
  hasIssuedAction,
  rememberIssuedAction,
  withPageExecutionLock,
} from "./submission-hands/page-bindings";
import {
  APPLICATION_FINAL_CONTROL_SELECTOR,
  observeApplicationForm,
} from "./submission-hands/read-form";

import { pageTraceIsPrivate } from "../page/page-trace/trace-privacy";
import { activeTaskPage, rememberTaskSendPage } from "../task-tabs/task-pages";
import { createPlaywrightApplyPageMechanics } from "../apply-page/create-apply-page";

/**
 * Re-observe the exact target and issue one click per call ID. Return page
 * and request facts; the application model records the observed outcome.
 * The press happens in the task tab the model works in.
 */
export async function executeExactlyOneFinalAction(
  formPage: Page,
  input: ExecuteExactlyOneFinalActionInput,
): Promise<ApplicationFinalActionResult> {
  const page = activeTaskPage(formPage);
  const expectedObservation = SubmissionObservationIdentitySchema.parse(
    input.expectedObservation,
  );
  const expectedControl = SubmissionFinalControlIdentitySchema.parse(
    input.expectedControl,
  );

  return withPageExecutionLock(page, async () => {
    const initialPage = readSafePageUrl(page.url());
    const initialFacts = emptyFacts(initialPage);
    if (input.signal?.aborted) {
      return blockedResult({
        reason: "aborted",
        observation: null,
        facts: initialFacts,
      });
    }
    let observation: ApplicationFormObservation;
    try {
      observation = await observeApplicationForm(page);
    } catch {
      return blockedResult({
        reason: "observation_failed",
        observation: null,
        facts: initialFacts,
      });
    }
    const control = observation.controls.find((entry) =>
      sameControlIdentity(entry.identity, expectedControl),
    );
    if (!control)
      return blockedResult({
        reason: "stale_control",
        observation,
        facts: initialFacts,
      });
    if (input.signal?.aborted)
      return blockedResult({
        reason: "aborted",
        observation,
        control,
        facts: initialFacts,
      });
    const key = input.callId ?? actionKey(expectedObservation, expectedControl);
    if (hasIssuedAction(page, key))
      return blockedResult({
        reason: "stale_control",
        observation,
        control,
        facts: initialFacts,
      });
    const targeted = Boolean(finalActionTargets.get(page)?.targets.length);
    const pressed = targeted
      ? actionLocator(page, control.identity.ref)
      : page.locator(APPLICATION_FINAL_CONTROL_SELECTOR).nth(control.ordinal);
    const finalObservation = observation,
      finalControl = control;
    const pageBefore = initialPage;
    rememberIssuedAction(page, key);
    rememberTaskSendPage(formPage, page);
    const press = watchPagePress(page, { applicationSend: true });
    let closing: Promise<void> | undefined;
    const stopAction = () => {
      closing = page.close().catch(() => undefined);
    };
    input.signal?.addEventListener("abort", stopAction, { once: true });
    let readReceipt: (() => Promise<PressReceipt | null>) | null = null;
    let actionCompleted = false,
      actionError: unknown = null;
    try {
      // Listening starts before the press and changes nothing it does.
      if (pressed && !input.signal?.aborted) {
        readReceipt = await armPressReceipt(pressed);
      }
      if (input.signal?.aborted) {
        throw new Error("Aborted");
      }
      if (targeted) {
        const result = await createPlaywrightApplyPageMechanics(
          page,
          input.signal,
        ).clickElement(control.identity.ref);
        if (!result.ok) throw new Error(result.error);
      } else {
        await withNavigationLiveness(
          page,
          (signal) =>
            clickPresent(
              page
                .locator(APPLICATION_FINAL_CONTROL_SELECTOR)
                .nth(control.ordinal),
              signal,
            ),
          input.signal,
        );
      }
      actionCompleted = true;
    } catch (error) {
      actionError = error;
    }
    const privatePage = pageTraceIsPrivate(page);
    let siteMessage = "";
    const pressFacts = await press
      .finish(input.signal)
      .then(async (facts) => {
        if (!privatePage && !input.signal?.aborted) {
          try {
            siteMessage = await withBrowserReadLiveness(
              page,
              () => readVisibleText(page.locator("body")),
              input.signal,
            );
          } catch {
            /* Navigation/read failure is returned as uncertainty. */
          }
        }
        return facts;
      })
      .finally(() => {
        input.signal?.removeEventListener("abort", stopAction);
        return closing;
      });
    const pageAfter = readSafePageUrl(page.url());
    // Whether the click reached the control, and what an embedded form's own
    // frame shows now: the top page's text alone cannot say.
    const receipt = readReceipt
      ? await withBrowserReadLiveness(page, readReceipt, input.signal).catch(
          () => null,
        )
      : null;
    if (!privatePage)
      siteMessage = [
        actionError
          ? describeBrowserError(
              actionError,
              "The control could not be pressed.",
            )
          : "",
        describePressReceipt(receipt, control.label),
        siteMessage,
      ]
        .filter(Boolean)
        .join("\n");
    return {
      outcome: "outcome_uncertain",
      reason: actionError === null ? "action_issued" : "action_error",
      observation: finalObservation,
      control: finalControl,
      facts: {
        actionAttempted: true,
        actionIssued: true,
        actionCompleted,
        pageBefore,
        pageAfter,
        urlChanged:
          pageBefore.origin !== pageAfter.origin ||
          pageBefore.safePath !== pageAfter.safePath,
        requestsObservedDuringAction: pressFacts.requestsAfterClick.length,
        requestsAfterClick: privatePage ? [] : pressFacts.requestsAfterClick,
      },
      ...(siteMessage ? { siteMessage } : {}),
    };
  });
}

function emptyFacts(
  page: ApplicationSafePageUrl,
): ApplicationExternalActionFacts {
  return {
    actionAttempted: false,
    actionIssued: false,
    actionCompleted: false,
    pageBefore: page,
    pageAfter: page,
    urlChanged: false,
    requestsObservedDuringAction: 0,
    requestsAfterClick: [],
  };
}

function sameControlIdentity(
  left: SubmissionFinalControlIdentity,
  right: SubmissionFinalControlIdentity,
): boolean {
  return left.ref === right.ref && left.signature === right.signature;
}

function blockedResult(input: {
  reason: ApplicationFinalActionBlockReason;
  observation: ApplicationFormObservation | null;
  control?: ApplicationFinalControl | null;
  facts: ApplicationExternalActionFacts;
}): ApplicationFinalActionResult {
  return {
    outcome: "not_submitted",
    reason: input.reason,
    observation: input.observation,
    control: input.control ?? null,
    facts: input.facts,
  };
}
