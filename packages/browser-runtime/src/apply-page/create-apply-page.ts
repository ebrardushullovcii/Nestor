import { withTaskPageTabs } from "../task-tabs/task-page-tabs";
import { clickPreparedLoginAction } from "../accounts/application-login-action";
import {
  primeUploadTargetField,
  uploadTargetField,
} from "../attachments/upload-file-gesture";
import { withAccountWindowSession } from "../accounts/account-window-session";
import type {
  ApplyPageSession,
  ApplyRawPageHands,
  ApplyServiceWorkerFinding,
  ApplyBlockedAttempt,
} from "@nestor/contracts";
import type { Page } from "playwright";
import {
  closePrepareOnlyIntermediateMutationWindow,
  ensurePrepareOnlyMutationGuard,
  openPrepareOnlyIntermediateMutationWindow,
  closePrepareOnlyAttachmentUploadWindow,
  openPrepareOnlyAttachmentUploadWindow,
  registerPrepareOnlyPreparedValue,
  readPrepareOnlyIntermediateWriteCount,
  drainPrepareOnlyIntermediateWrites,
  getBlockedPrepareOnlyAttempts,
} from "../prepare-only/playwright-application-flow";
import { adoptApplyPopup } from "../page-mechanics/actions/task-popups";
import {
  controlLocator,
  actionLocator,
  linkLocator,
  clickableLocator,
} from "../page-mechanics/actions/locators";
import { clickAndSettle } from "../page-mechanics/actions/page-writes";
import { createReadingHands } from "../page-mechanics/observation/reading-hands";
import { createTextHands } from "../page-mechanics/actions/text-hands";
import { createChoiceHands } from "../page-mechanics/actions/choice-hands";
import { createPressHands } from "../page-mechanics/actions/press-hands";
import { createNavigationHands } from "../page-mechanics/actions/navigation-hands";
import {
  prepareOptionSelection,
  registerToggleValues,
} from "../page-mechanics/observation/declared-values";

import { watchAttachmentUploads } from "../attachments/upload-ledger/watch-uploads";
import { tracePage } from "../page/page-trace/capture-trace";
import { tracePageHands } from "../page/page-trace/trace-hands";
import {
  activeTaskPage,
  configureTaskPageOwner,
} from "../task-tabs/task-pages";
import { watchFormMutations } from "../requests/page-press/watch-form-mutations";
import type { ApplicationRunServiceWorkerSentinel } from "../prepare-only/service-worker-sentinel";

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

const attemptWeight = (attempt: ApplyBlockedAttempt): number =>
  attempt.kind.includes("submit")
    ? 3
    : attempt.kind === "download"
      ? 2
      : attempt.kind === "popup_open" || attempt.kind === "window_open"
        ? 1
        : 0;

/** Hands out each blocked attempt once, the most telling first. */
function createBlockedAttemptReader(
  page: Page,
): () => Promise<ApplyBlockedAttempt | null> {
  // Attempts already handed to the workflow layer. Each read hands out one
  // it has not seen, and the one that matters most first: the page trying to
  // open a tab or send the form is never hidden behind its own analytics.
  const handedOut = new Set<string>();
  return async (): Promise<ApplyBlockedAttempt | null> => {
    const unseen = (await getBlockedPrepareOnlyAttempts(page)).filter(
      (attempt) =>
        !handedOut.has(
          `${attempt.kind}|${attempt.method}|${attempt.url ?? ""}|${attempt.at}`,
        ),
    );
    if (unseen.length === 0) {
      return null;
    }
    const chosen = unseen.reduce((best, attempt) =>
      attemptWeight(attempt) > attemptWeight(best) ? attempt : best,
    );
    handedOut.add(
      `${chosen.kind}|${chosen.method}|${chosen.url ?? ""}|${chosen.at}`,
    );
    return chosen;
  };
}
