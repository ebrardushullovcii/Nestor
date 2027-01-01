import { withNavigationLiveness } from "../../page/browser-navigation";
import type { BrowserSessionRuntime } from "../../shared/runtime-types";
import {
  ensurePrepareOnlyMutationGuard,
  closePrepareOnlyAuthorizedFormActionWindow,
  closePrepareOnlyFinalActionWindow,
  allowPrepareOnlyRunNavigation,
  openPrepareOnlyFinalActionWindow,
} from "../../prepare-only/playwright-application-flow";

import type { RuntimeState } from "../playwright-runtime-state";
import { reserveEmbeddedApplicationTab } from "./embedded-tabs";
import { usePage } from "./page-use";
import { getContext } from "../chrome-session/connect-browser";
import { saveReviewedPreparedForm } from "./saved-forms";
import {
  selectPreparedApplicationPage,
  focusPreparedApplicationPage,
  bindPreparedApplicationPage,
  rebindPreparedApplicationPage,
  renameApplicationPageBinding,
  releaseApplicationPage,
} from "./prepared-pages";
import {
  observeApplicationFormForSource,
  applyPageMechanicsForSource,
  installApplyPrepareOnlyGuardForSource,
  executeExactlyOneFinalActionForSource,
  sendPressedOn,
} from "./form-actions";
import { readRawApplyPage } from "../../page-mechanics/observation/read-page";
import { armPlaywrightApplicationFormAction } from "../../page-mechanics/actions/locators";
import { isHttpUrlLike } from "./reusable-page";
import {
  ACCOUNT_WINDOW_OPEN_MESSAGE,
  hasActiveAccountWindow,
} from "../../prepare-only/service-worker-sentinel";

/**
 * How long a prepared page stays open to the person's own submit after they
 * open it to finish it themselves. Job Finder locks it again as soon as it
 * works on that page.
 */
const PERSON_HANDOFF_WINDOW_MS = 12 * 60 * 60 * 1000;

/** The live page of one prepared application, and who works in it. */
export function createApplicationPageMethods(
  runtime: RuntimeState,
): Pick<
  BrowserSessionRuntime,
  | "observeApplicationForm"
  | "focusApplicationPageBinding"
  | "focusRetainedApplicationPage"
  | "readApplicationPageBinding"
  | "reloadApplicationPageBinding"
  | "armApplicationFormAction"
  | "closeApplicationFormAction"
  | "handApplicationPageToPerson"
  | "noteApplicationPageWithPerson"
  | "readApplicationPageWithPerson"
  | "releaseApplicationPageBinding"
  | "renameApplicationPageBinding"
  | "transferApplicationPageBinding"
  | "applyPageMechanics"
  | "installApplyPrepareOnlyGuard"
  | "executeExactlyOneFinalAction"
> {
  return {
    observeApplicationForm: (...args) =>
      observeApplicationFormForSource(runtime, ...args),
    async focusApplicationPageBinding(_source, pageBindingKey) {
      try {
        await rebindPreparedApplicationPage(runtime, pageBindingKey);
      } catch (error) {
        // Use the existing lost-page recovery in the workspace instead of
        // leaving a changed form marked ready behind a button that loops.
        // A transient failure keeps its snapshot and its cause; Open must
        // not silently turn a no-model reopen into another preparation.
        if (runtime.formRecovery.get(pageBindingKey)?.snapshot) throw error;
        runtime.formRecovery.delete(pageBindingKey);
        runtime.markedPreparedApplicationKeys.delete(pageBindingKey);
        runtime.preparedPagesWithPerson.delete(pageBindingKey);
        return false;
      }
      return focusPreparedApplicationPage(
        runtime.preparedApplicationPages,
        pageBindingKey,
      );
    },
    async focusRetainedApplicationPage(_source, pageBindingKey) {
      if (runtime.options.browserHost?.focusRetainedApplicationPage)
        return runtime.options.browserHost.focusRetainedApplicationPage(
          pageBindingKey,
        );
      return focusPreparedApplicationPage(
        runtime.preparedApplicationPages,
        pageBindingKey,
      );
    },
    async readApplicationPageBinding(_source, pageBindingKey) {
      await rebindPreparedApplicationPage(runtime, pageBindingKey);
      const page = selectPreparedApplicationPage(
        runtime.preparedApplicationPages,
        pageBindingKey,
      );
      const raw = await readRawApplyPage(page);
      return {
        ...raw,
        controls: raw.controls.map((control) =>
          control.inputType.toLowerCase() === "password"
            ? { ...control, value: "" }
            : control,
        ),
      };
    },
    async reloadApplicationPageBinding(
      _source,
      pageBindingKey,
      applicationUrl,
    ) {
      await rebindPreparedApplicationPage(runtime, pageBindingKey).catch(
        () => undefined,
      );
      let page = runtime.preparedApplicationPages.get(pageBindingKey);
      if (!page || page.isClosed()) {
        if (!applicationUrl || !isHttpUrlLike(applicationUrl))
          throw new Error("The application entry page is unavailable.");
        const context = await getContext(runtime);
        const release = runtime.usesEmbeddedBrowserHost
          ? await reserveEmbeddedApplicationTab(
              context,
              undefined,
              undefined,
              undefined,
              runtime.hostTabCount,
              runtime.hostWorkingTabCount,
              runtime.hostHasCapacity,
            )
          : () => undefined;
        try {
          page = await context.newPage();
          await ensurePrepareOnlyMutationGuard(page, false);
          allowPrepareOnlyRunNavigation(page, applicationUrl);
          const opened = page;
          await withNavigationLiveness(opened, () =>
            opened.goto(applicationUrl, {
              waitUntil: "domcontentloaded",
              timeout: 0,
            }),
          );
          bindPreparedApplicationPage(runtime, pageBindingKey, page);
          await runtime.options.onApplicationPageRestored?.(
            pageBindingKey,
            page,
          );
          return;
        } catch (error) {
          runtime.preparedApplicationPages.delete(pageBindingKey);
          await page?.close({ runBeforeUnload: false }).catch(() => undefined);
          throw error;
        } finally {
          release();
        }
      }
      // Re-enter with GET; never replay a credential, challenge or application POST.
      allowPrepareOnlyRunNavigation(page, applicationUrl ?? page.url());
      const bound = page;
      await withNavigationLiveness(bound, () =>
        bound.goto(applicationUrl ?? bound.url(), {
          waitUntil: "domcontentloaded",
          timeout: 0,
        }),
      );
    },
    async armApplicationFormAction(_source, input) {
      await rebindPreparedApplicationPage(runtime, input.pageBindingKey);
      const page = selectPreparedApplicationPage(
        runtime.preparedApplicationPages,
        input.pageBindingKey,
      );
      await closePrepareOnlyAuthorizedFormActionWindow(page);
      const raw = await readRawApplyPage(page);
      const action = raw.actions.find(
        (candidate) => (candidate.ref ?? `a${candidate.index}`) === input.ref,
      );
      if (
        raw.url !== input.pageUrl ||
        !action ||
        !action.visible ||
        action.disabled ||
        action.label.trim() !== input.label ||
        action.formAction !== input.formAction ||
        action.formMethod?.toUpperCase() !== input.formMethod
      ) {
        throw new Error(
          "The exact observed form action changed before handoff.",
        );
      }
      await armPlaywrightApplicationFormAction(page, input.ref);
    },
    async closeApplicationFormAction(_source, pageBindingKey) {
      runtime.preparedPagesWithPerson.delete(pageBindingKey);
      await rebindPreparedApplicationPage(runtime, pageBindingKey);
      const page = runtime.preparedApplicationPages.get(pageBindingKey);
      if (!page || page.isClosed()) return;
      await closePrepareOnlyAuthorizedFormActionWindow(page);
      await closePrepareOnlyFinalActionWindow(page);
    },
    async handApplicationPageToPerson(_source, pageBindingKey) {
      await rebindPreparedApplicationPage(runtime, pageBindingKey);
      const live = runtime.preparedApplicationPages.get(pageBindingKey);
      if (
        (!live || live.isClosed()) &&
        runtime.options.browserHost?.applicationPageWithPerson?.(pageBindingKey)
      ) {
        const owned = await runtime.options.browserHost
          .ownedApplicationPage?.(pageBindingKey)
          .catch(() => null);
        if (owned && !owned.page) {
          runtime.preparedPagesWithPerson.add(pageBindingKey);
          return;
        }
      }
      const page = selectPreparedApplicationPage(
        runtime.preparedApplicationPages,
        pageBindingKey,
      );
      if (hasActiveAccountWindow(page))
        return { ok: false, error: ACCOUNT_WINDOW_OPEN_MESSAGE };
      const releasePageUse = usePage(runtime, page);
      try {
        await saveReviewedPreparedForm(runtime, pageBindingKey, page);
        await openPrepareOnlyFinalActionWindow(page, PERSON_HANDOFF_WINDOW_MS);
        runtime.preparedPagesWithPerson.add(pageBindingKey);
      } finally {
        releasePageUse();
      }
    },
    noteApplicationPageWithPerson(_source, pageBindingKey) {
      runtime.preparedPagesWithPerson.add(pageBindingKey);
    },
    async readApplicationPageWithPerson(_source, pageBindingKey, readOptions) {
      if (!runtime.preparedPagesWithPerson.has(pageBindingKey)) return null;
      const page = runtime.preparedApplicationPages.get(pageBindingKey);
      if (!page || page.isClosed()) return null;
      if (readOptions?.onlyIfSendPressed && !(await sendPressedOn(page)))
        return null;
      return readRawApplyPage(page);
    },
    releaseApplicationPageBinding: (_source, key) =>
      releaseApplicationPage(runtime, key),
    renameApplicationPageBinding: (_source, previousKey, nextKey) =>
      renameApplicationPageBinding(runtime, previousKey, nextKey),
    async transferApplicationPageBinding(_source, previousKey, nextKey) {
      await rebindPreparedApplicationPage(runtime, previousKey);
      const page = runtime.preparedApplicationPages.get(previousKey);
      if (!page || page.isClosed()) return false;
      if (previousKey === nextKey) return true;
      await closePrepareOnlyAuthorizedFormActionWindow(page);
      await closePrepareOnlyFinalActionWindow(page);
      await renameApplicationPageBinding(runtime, previousKey, nextKey);
      runtime.preparedPagesWithPerson.delete(previousKey);
      runtime.preparedPagesWithPerson.delete(nextKey);
      return true;
    },
    applyPageMechanics: (...args) =>
      applyPageMechanicsForSource(runtime, ...args),
    installApplyPrepareOnlyGuard: (...args) =>
      installApplyPrepareOnlyGuardForSource(runtime, ...args),
    executeExactlyOneFinalAction: (...args) =>
      executeExactlyOneFinalActionForSource(runtime, ...args),
  };
}
