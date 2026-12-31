import { withTaskPageTabs } from "./task-page-tabs";
import { clickPreparedLoginAction } from "./application-login-action";
import {
  primeUploadTargetField,
  uploadTargetField,
} from "./upload-file-gesture";
import { withAccountWindowSession } from "./account-window-session";
import type {
  ApplyPageSession,
  ApplyRawPageHands,
  ApplyServiceWorkerFinding,
} from "@nestor/contracts";
import type { Page } from "playwright";

export {
  installPageMessageRecorderInPage,
  PAGE_MESSAGE_CONSOLE_PREFIX,
  pageMessageReadsAsFailure,
} from "./page-messages";
import {
  closePrepareOnlyIntermediateMutationWindow,
  ensurePrepareOnlyMutationGuard,
  openPrepareOnlyIntermediateMutationWindow,
  closePrepareOnlyAttachmentUploadWindow,
  openPrepareOnlyAttachmentUploadWindow,
  registerPrepareOnlyPreparedValue,
  readPrepareOnlyIntermediateWriteCount,
  drainPrepareOnlyIntermediateWrites,
} from "./playwright-application-flow";
import { adoptApplyPopup } from "./page-mechanics/task-popups";
import {
  controlLocator,
  actionLocator,
  linkLocator,
  clickableLocator,
} from "./page-mechanics/locators";
import { clickAndSettle } from "./page-mechanics/page-writes";
import { createReadingHands } from "./page-mechanics/reading-hands";
import { createTextHands } from "./page-mechanics/text-hands";
import { createChoiceHands } from "./page-mechanics/choice-hands";
import { createPressHands } from "./page-mechanics/press-hands";
import { createNavigationHands } from "./page-mechanics/navigation-hands";
import {
  prepareOptionSelection,
  registerToggleValues,
} from "./page-mechanics/declared-values";
import { createBlockedAttemptReader } from "./page-mechanics/blocked-attempts";
import { watchAttachmentUploads } from "./upload-ledger/watch-uploads";
import { tracePage } from "./page-trace/capture-trace";
import { tracePageHands } from "./page-trace/trace-hands";
import { activeTaskPage, configureTaskPageOwner } from "./task-tabs/task-pages";
import { watchFormMutations } from "./page-press/watch-form-mutations";
import type { ApplicationRunServiceWorkerSentinel } from "./prepare-only/service-worker-sentinel";

/**
 * Reading and writing an application form, and nothing else.
 *
 * This is the browser half of the apply seam. It knows how to find the
 * controls on a page, report what they say about themselves, and change one of
 * them. It does not know what a resume field is, which control should be
 * touched next, or whether a write is allowed; that is workflow policy and
 * lives above this layer.
 */

export { APPLY_CONTROL_SELECTOR } from "@nestor/contracts";
export { APPLY_PAGE_SELECTORS } from "./page-mechanics/selectors";
export { collectApplyDocumentSnapshot } from "./page-mechanics/collect-document-snapshot";

export { readVisibleVerificationInputs } from "./page-trace/verification-inputs";

export { personSubmissionObserverSource } from "./person-submission-observer";

/** The live-page implementation of the apply mechanics. */
export function createPlaywrightApplyPageMechanics(
  page: Page,
  signal?: AbortSignal,
): ApplyRawPageHands {
  const hands = withTaskPageTabs(page, createSinglePageMechanics);
  if (!signal) return hands;
  // Tabs are cached per page, while Stop belongs to the current run.
  return {
    ...hands,
    clickElement(ref, options) {
      const press = { applicationSend: false, ...options, signal };
      return hands.clickElement(ref, press);
    },
  };
}

function createSinglePageMechanics(page: Page): ApplyRawPageHands {
  // Before any file is attached, so the request that carries it is seen.
  watchAttachmentUploads(page);
  return tracePageHands(page, {
    ...createReadingHands(page),
    ...createTextHands(page),
    ...createChoiceHands(page),
    ...createPressHands(page),
    ...createNavigationHands(page),
  });
}

/**
 * One open application page and the safety mechanics that go with it.
 *
 * Everything the workflow layer is allowed to do to this page is here, and
 * nothing here decides anything.
 */
export function createPlaywrightApplyPageSession(input: {
  page: Page;
  onPage?: (page: Page) => void | Promise<void>;
  sentinel?: ApplicationRunServiceWorkerSentinel;
  signal?: AbortSignal;
}) {
  const { page } = input;
  configureTaskPageOwner(page, input.onPage);
  const mechanics = createPlaywrightApplyPageMechanics(page, input.signal);
  const session: ApplyPageSession = {
    ...mechanics,
    clickAuthorizedFormAction: mechanics.clickAuthorizedFormAction!,
    clickAuthorizedLoginAction: async (grant) => {
      const locator = actionLocator(page, grant.ref);
      if (!locator)
        return { ok: false, error: "The sign-in control is unavailable." };
      return clickPreparedLoginAction(
        page,
        locator,
        grant,
        async () => {
          try {
            return await clickAndSettle(page, locator, input.signal);
          } finally {
            await tracePage(page, "login_action");
          }
        },
        input.signal,
      );
    },
    clickWithoutWrites: (expected) => mechanics.clickElement(expected.ref),
    clickBoundAction: (expected) => mechanics.clickElement(expected.ref),
    setToggle: async (ref, checked) => {
      await registerToggleValues(page, ref, checked);
      return mechanics.setToggle(ref, checked);
    },
    chooseOption: async (ref, optionLabel) => {
      await prepareOptionSelection(page, ref, optionLabel);
      return mechanics.chooseOption(ref, optionLabel);
    },
    selectOption: async (ref, optionLabel, options) => {
      options?.signal?.throwIfAborted();
      await prepareOptionSelection(page, ref, optionLabel);
      return mechanics.selectOption
        ? mechanics.selectOption(ref, optionLabel, options)
        : mechanics.chooseOption(ref, optionLabel);
    },
    uploadFile: async (ref, file) => {
      const closedShadow = /^s\d+$/u.test(ref);
      const target = closedShadow
        ? null
        : (controlLocator(page, ref) ??
          actionLocator(page, ref) ??
          clickableLocator(page, ref) ??
          linkLocator(page, ref));
      // The file input's own name or id, null for custom dropzone triggers
      // (which still need the upload window open), or false when absent.
      const fileField = closedShadow
        ? null
        : target
          ? await uploadTargetField(target)
          : false;
      if (fileField !== false)
        await openPrepareOnlyAttachmentUploadWindow(page, file, fileField);
      primeUploadTargetField(page, ref, fileField);
      return mechanics.uploadFile(ref, file);
    },
    installPrepareOnlyGuard: async (guardInput) => {
      await ensurePrepareOnlyMutationGuard(
        page,
        guardInput.intermediateMutationsAuthorized,
        guardInput.allowedOrigins,
        guardInput.attachmentUploadsAuthorized === true,
      );
    },
    readBlockedAttempt: createBlockedAttemptReader(page),
    registerPreparedValue: (value) =>
      registerPrepareOnlyPreparedValue(page, value),
    openIntermediateWriteWindow: async () => {
      await openPrepareOnlyIntermediateMutationWindow(page);
    },
    closeUploadWindow: () => closePrepareOnlyAttachmentUploadWindow(page),
    closeIntermediateWriteWindow: () =>
      closePrepareOnlyIntermediateMutationWindow(page),
    readIntermediateWriteCount: () =>
      readPrepareOnlyIntermediateWriteCount(page),
    drainIntermediateWrites: () => drainPrepareOnlyIntermediateWrites(page),
    checkServiceWorker: async (): Promise<ApplyServiceWorkerFinding | null> => {
      const finding = await input.sentinel?.check("form_preparation");
      if (!finding) {
        return null;
      }
      return {
        reason: finding.reason,
        summary:
          "A background worker on this site can change the page while Job Finder is on it.",
        detail: finding.detail,
      };
    },
  };
  const accountWindowSession = withAccountWindowSession({
    ...input,
    session,
    locate: (ref) =>
      controlLocator(page, ref) ??
      actionLocator(page, ref) ??
      linkLocator(page, ref) ??
      clickableLocator(page, ref),
    click: async (locator) => {
      try {
        return await clickAndSettle(page, locator, input.signal);
      } finally {
        await tracePage(page, "account_action");
      }
    },
    mechanics: (child) =>
      createPlaywrightApplyPageMechanics(child, input.signal),
    adoptOpenedTab: (index, keepPopup) =>
      adoptApplyPopup(activeTaskPage(page), index, keepPopup),
  });
  return {
    ...accountWindowSession,
    watchFormMutations: watchFormMutations.bind(undefined, page),
  };
}
