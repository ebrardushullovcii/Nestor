import {
  trackAccountFlowEntry,
  readAccountFlowEntry,
} from "../../accounts/account-flow-entry";
import type { Page } from "playwright";
import type { JobSource, ApplyRawPageHands } from "@nestor/contracts";
import { ensurePrepareOnlyMutationGuard } from "../../prepare-only/playwright-application-flow";

import { executeExactlyOneFinalAction as executeExactlyOneFinalActionOnPage } from "../../sending/application-submission-browser-hands";
import type { RuntimeState } from "../playwright-runtime-state";
import { usePage } from "./page-use";
import { getReadyPage, getPreparedApplicationPage } from "./ready-page";
import type {
  ExecuteExactlyOneFinalActionInput,
  ObserveApplicationFormOptions,
} from "../../shared/submission-types";
import { observeApplicationForm as observeApplicationFormOnPage } from "../../sending/submission-hands/read-form";
import { tracePage } from "../../page/page-trace/capture-trace";
import { activeTaskPage } from "../../task-tabs/task-pages";
import { createPlaywrightApplyPageMechanics } from "../../apply-page/create-apply-page";

/** The person pressed this form's Send; a page it cannot read counts too. */
export async function sendPressedOn(page: Page): Promise<boolean> {
  return page
    .evaluate(
      () =>
        typeof (
          window as unknown as Record<
            string,
            { sendPressedAt?: number } | undefined
          >
        )["__nestorPrepareOnlyMutationGuardV1"]?.sendPressedAt === "number",
    )
    .catch(() => true);
}

export async function observeApplicationFormForSource(
  runtime: RuntimeState,
  source: JobSource,
  observeOptions?: ObserveApplicationFormOptions,
) {
  return observeApplicationFormOnPage(
    await getPreparedApplicationPage(
      runtime,
      source,
      observeOptions?.pageBindingKey,
    ),
    observeOptions,
  );
}

/**
 * The reading and writing hands for the application page this source has
 * open. The page itself never leaves this module: the caller gets a set of
 * bounded operations on it and nothing else.
 */
export function applyPageMechanicsForSource(
  runtime: RuntimeState,
  source: JobSource,
): ApplyRawPageHands {
  let primaryPage: Page | null = null;
  const onReadyPage = async <TResult>(
    operation: (page: Page) => Promise<TResult>,
  ): Promise<TResult> => {
    const page =
      primaryPage && !primaryPage.isClosed()
        ? primaryPage
        : (primaryPage = await getReadyPage(runtime, source));
    trackAccountFlowEntry(page);
    return operation(page);
  };

  return {
    readPage: () =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).readPage(),
      ),
    screenshot: (frame) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).screenshot!(frame),
      ),
    pointer: (input) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).pointer!(input),
      ),
    openTab: (url) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).openTab!(url),
      ),
    switchTab: (id) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).switchTab!(id),
      ),
    closeTab: (id) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).closeTab!(id),
      ),
    closeAuxiliaryTabs: () =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).closeAuxiliaryTabs!(),
      ),
    readMailboxSession: () =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).readMailboxSession!(),
      ),
    readProviderSessions: () =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).readProviderSessions!(),
      ),
    readAccountFlowEntry: (origins) =>
      onReadyPage((page) =>
        Promise.resolve(readAccountFlowEntry(page, origins)),
      ),
    fillText: (ref, value) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).fillText(ref, value),
      ),
    typeKeys: (ref, text, options) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).typeKeys!(ref, text, options),
      ),
    chooseOption: (ref, optionLabel) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).chooseOption(ref, optionLabel),
      ),
    selectOption: (ref, optionLabel, options) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).selectOption!(
          ref,
          optionLabel,
          options,
        ),
      ),
    readOptions: (ref) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).readOptions!(ref),
      ),
    inspectPicker: (ref, options) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).inspectPicker!(ref, options),
      ),
    setToggle: (ref, checked) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).setToggle(ref, checked),
      ),
    uploadFile: (ref, file) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).uploadFile(ref, file),
      ),
    clickAction: (ref) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).clickAction(ref),
      ),
    followLink: (ref) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).followLink(ref),
      ),
    navigate: (...args) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).navigate(...args),
      ),
    clickElement: (ref, options) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).clickElement(ref, options),
      ),
    pressKey: (ref, key) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).pressKey(ref, key),
      ),
    scroll: (direction) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).scroll(direction),
      ),
    wait: (milliseconds) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).wait(milliseconds),
      ),
    goBack: () =>
      onReadyPage((page) => createPlaywrightApplyPageMechanics(page).goBack()),
    readText: (ref) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).readText(ref),
      ),
    adoptOpenedTab: (index) =>
      onReadyPage((page) =>
        createPlaywrightApplyPageMechanics(page).adoptOpenedTab!(index),
      ),
  };
}

/**
 * Installs the guard that keeps a prepare-only run from transmitting
 * anything on this source's application page. The page stays here.
 */
export async function installApplyPrepareOnlyGuardForSource(
  runtime: RuntimeState,
  source: JobSource,
  guardInput: {
    intermediateMutationsAuthorized: boolean;
    allowedOrigins: readonly string[];
  },
): Promise<void> {
  await ensurePrepareOnlyMutationGuard(
    await getPreparedApplicationPage(runtime, source),
    guardInput.intermediateMutationsAuthorized,
    guardInput.allowedOrigins,
  );
}

export async function executeExactlyOneFinalActionForSource(
  runtime: RuntimeState,
  source: JobSource,
  actionInput: ExecuteExactlyOneFinalActionInput,
) {
  actionInput.signal?.throwIfAborted();
  const formPage = await getPreparedApplicationPage(
    runtime,
    source,
    actionInput.pageBindingKey,
  );
  // The press lands in the task tab the model works in, such as a mailbox.
  const page = activeTaskPage(formPage);
  // Marks the page in use so tab reclamation cannot close it mid-send.
  const releasePageUse = usePage(runtime, page);
  try {
    return await executeExactlyOneFinalActionOnPage(formPage, actionInput);
  } finally {
    await tracePage(page, "final_action");
    releasePageUse();
  }
}
