import type { BrowserContext, Page } from "playwright";
import type { ApplicationPageReopenProgress } from "@nestor/contracts";

import { ensurePrepareOnlyMutationGuard } from "../../prepare-only/playwright-application-flow";

import {
  type RuntimeState,
  pagesInUseByOtherRuns,
  getLivePreparedApplicationPages,
} from "../playwright-runtime-state";
import { takeExecutionHandoff } from "./page-use";
import { getContext } from "../chrome-session/connect-browser";
import { loadSavedForm, invalidateSavedForm } from "./saved-forms";
import { markPreparedPage, readPreparedPageMark } from "./prepared-page-mark";
import { bindTracePage } from "../../page/page-trace/trace-bindings";
import { traceFinalPage } from "../../page/page-trace/capture-trace";
import {
  closeTaskAuxiliaryTabs,
  taskSendPage,
} from "../../task-tabs/task-pages";
import { bringPageToFrontBestEffort } from "./reusable-page";
import { restorePreparedForm } from "../../prepared-form/restore-form";

export function selectPreparedApplicationPage<
  TPage extends Pick<Page, "isClosed">,
>(preparedPages: ReadonlyMap<string, TPage>, pageBindingKey: string): TPage {
  const preparedPage = preparedPages.get(pageBindingKey) ?? null;
  if (!preparedPage) {
    throw new Error("The exact prepared application page is no longer open.");
  }
  if (preparedPage.isClosed()) {
    throw new Error("The prepared application page was closed.");
  }
  return preparedPage;
}

export async function focusPreparedApplicationPage<
  TPage extends Pick<Page, "isClosed" | "bringToFront">,
>(
  preparedPages: ReadonlyMap<string, TPage>,
  pageBindingKey: string,
): Promise<boolean> {
  let page: TPage;
  try {
    page = selectPreparedApplicationPage(preparedPages, pageBindingKey);
  } catch {
    return false;
  }
  await bringPageToFrontBestEffort(page);
  return true;
}

export function bindPreparedApplicationPage(
  runtime: RuntimeState,
  key: string,
  page: Page,
): void {
  bindTracePage(page, key, runtime.options.browserHost?.capturePageForTrace);
  const alreadyBound = runtime.preparedApplicationPages.get(key) === page;
  runtime.preparedApplicationPages.set(key, page);
  runtime.markedPreparedApplicationKeys.add(key);
  void markPreparedPage(runtime, key, page);
  if (alreadyBound) return;
  page.once?.("close", () => {
    if (runtime.preparedApplicationPages.get(key) !== page) return;
    runtime.preparedApplicationPages.delete(key);
    // CDP detachment also closes Playwright's Page while the native tab
    // remains with the person. Keep its marker until native destruction.
  });
}

/**
 * Finds the exact tab of a prepared application again after the automation
 * connection was dropped (the person took over or paused the browser), by
 * the key that tab carries, and only on a browser that is already open.
 */
export async function rebindPreparedApplicationPage(
  runtime: RuntimeState,
  key: string,
  onProgress?: (progress: ApplicationPageReopenProgress) => void,
): Promise<void> {
  const current = runtime.preparedApplicationPages.get(key);
  if (current && !current.isClosed()) {
    // Keep the mark fresh across the form's own navigations.
    await markPreparedPage(runtime, key, current);
    return;
  }
  const owned = await runtime.options.browserHost?.ownedApplicationPage?.(key);
  if (owned) {
    // A live native tab excludes both a duplicate refill and a mark scan.
    if (owned.page && !owned.page.isClosed()) {
      bindPreparedApplicationPage(runtime, key, owned.page);
      await markPreparedPage(runtime, key, owned.page);
      await ensurePrepareOnlyMutationGuard(owned.page, false);
    }
    return;
  }
  await loadSavedForm(runtime, key);
  const recovery = runtime.formRecovery.get(key);
  if (recovery?.snapshot) {
    let pending = runtime.recoveringForms.get(key);
    if (!pending) {
      const snapshot = recovery.snapshot;
      delete recovery.reopenedStep;
      pending = (async () => {
        let failure:
          | "form_changed"
          | "attachment_unavailable"
          | "reopen_failed" = "reopen_failed";
        const page = await restorePreparedForm({
          context: await getContext(runtime),
          snapshot,
          files: recovery.files,
          guard: recovery.guard,
          onStepReset: (step) => {
            recovery.reopenedStep = step;
          },
          onProgress: (phase) => onProgress?.({ resultId: key, phase }),
          onFailure: (reason) => {
            failure = reason;
          },
        });
        if (!page) {
          if (failure !== "reopen_failed")
            await invalidateSavedForm(runtime, key, failure);
          throw new Error(
            `The saved form could not be refilled exactly (${failure}). ${failure === "reopen_failed" ? "Try opening it again." : "Prepare the application again before sending."}`,
          );
        }
        if (runtime.formRecovery.get(key) !== recovery) {
          await page.close({ runBeforeUnload: false });
          throw new Error("Application changed while reopening");
        }
        bindPreparedApplicationPage(runtime, key, page);
        await markPreparedPage(runtime, key, page);
        delete recovery.snapshot;
        try {
          await runtime.options.onApplicationPageRestored?.(
            key,
            page,
            recovery.saved?.label,
          );
        } catch (error) {
          recovery.snapshot = snapshot;
          runtime.preparedApplicationPages.delete(key);
          await page.close({ runBeforeUnload: false }).catch(() => undefined);
          throw error;
        }
      })().finally(() => runtime.recoveringForms.delete(key));
      runtime.recoveringForms.set(key, pending);
    }
    await pending;
    return;
  }
  if (
    !runtime.markedPreparedApplicationKeys.has(key) ||
    !runtime.options.browserHost
  )
    return;
  const browser = await runtime.options.browserHost
    .getOpenBrowser()
    .catch(() => null);
  if (!browser) return;
  const candidates = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((page) => !page.isClosed());
  if (!candidates.length) return;
  const probe = new AbortController();
  const matched = await new Promise<Page | null>((resolve) => {
    let remaining = candidates.length;
    let settled = false;
    for (const page of candidates) {
      void readPreparedPageMark(runtime, page, probe.signal).then((mark) => {
        if (settled) return;
        if (mark === key) {
          settled = true;
          probe.abort();
          resolve(page);
          return;
        }
        remaining -= 1;
        if (remaining === 0) {
          settled = true;
          resolve(null);
        }
      });
    }
  });
  if (!matched || matched.isClosed()) return;
  bindPreparedApplicationPage(runtime, key, matched);
  // The in-page half of the prepare-only guard lives in the tab and
  // survived; its network half went with the old connection.
  await ensurePrepareOnlyMutationGuard(matched, false).catch(() => undefined);
}

/** Move only key-scoped recovery state; native ownership needs no CDP Page. */
export async function renameApplicationPageBinding(
  runtime: RuntimeState,
  previousKey: string,
  nextKey: string,
): Promise<void> {
  if (previousKey === nextKey) return;
  const recovery = runtime.formRecovery.get(previousKey);
  runtime.formRecovery.delete(previousKey);
  if (recovery) {
    if (recovery.saved) recovery.saved = { ...recovery.saved, id: nextKey };
    runtime.formRecovery.set(nextKey, recovery);
  }
  if (runtime.recoveryUnavailable.delete(previousKey))
    runtime.recoveryUnavailable.add(nextKey);
  if (runtime.markedPreparedApplicationKeys.delete(previousKey))
    runtime.markedPreparedApplicationKeys.add(nextKey);
  if (runtime.preparedPagesWithPerson.delete(previousKey))
    runtime.preparedPagesWithPerson.add(nextKey);
  const page = runtime.preparedApplicationPages.get(previousKey);
  runtime.preparedApplicationPages.delete(previousKey);
  if (page && !page.isClosed()) {
    bindPreparedApplicationPage(runtime, nextKey, page);
    await markPreparedPage(runtime, nextKey, page);
  }
  await runtime.formSaveChains.get(previousKey)?.catch(() => undefined);
  const saved = await runtime.preparedFormStore?.get(previousKey);
  if (saved) {
    await runtime.preparedFormStore!.save({ ...saved, id: nextKey });
    await runtime.preparedFormStore!.delete(previousKey);
  }
}

/** Forgets a finished application's page and closes its exact retained tab. */
export async function releaseApplicationPage(
  runtime: RuntimeState,
  key: string,
): Promise<void> {
  takeExecutionHandoff(runtime, key)?.release();
  const hadSnapshot = Boolean(runtime.formRecovery.get(key)?.snapshot);
  runtime.formRecovery.delete(key);
  runtime.recoveryUnavailable.delete(key);
  await runtime.formSaveChains.get(key)?.catch(() => undefined);
  await runtime.preparedFormStore?.delete(key);
  // Completing an evicted application must not reopen it just to close it.
  if (!hadSnapshot) await rebindPreparedApplicationPage(runtime, key);
  const page = runtime.preparedApplicationPages.get(key);
  runtime.preparedApplicationPages.delete(key);
  runtime.markedPreparedApplicationKeys.delete(key);
  runtime.preparedPagesWithPerson.delete(key);
  if (page && !page.isClosed()) {
    // The tab that carried the send, such as the mailbox for an
    // application by email, is the final evidence when it is still open.
    const sendPage = taskSendPage(page);
    await traceFinalPage(sendPage ?? page);
    await closeTaskAuxiliaryTabs(page, { keepSendTab: false }).catch(
      () => undefined,
    );
    await sendPage?.close().catch(() => undefined);
    await page.close().catch(() => undefined);
  }
}

export async function getProtectedApplicationPages(
  runtime: RuntimeState,
  context: BrowserContext,
): Promise<Page[]> {
  const roots = new Set([
    ...getLivePreparedApplicationPages(runtime),
    ...pagesInUseByOtherRuns(runtime),
  ]);
  const protectedPages = new Set(roots);
  for (const candidate of context.pages()) {
    if (candidate.isClosed() || protectedPages.has(candidate)) continue;
    let current: Page | null = candidate;
    const seen = new Set<Page>();
    for (let depth = 0; current && depth < 8; depth += 1) {
      if (seen.has(current) || typeof current.opener !== "function") break;
      seen.add(current);
      current = await current.opener().catch(() => null);
      if (current && roots.has(current)) {
        protectedPages.add(candidate);
        break;
      }
    }
  }
  return [...protectedPages];
}
