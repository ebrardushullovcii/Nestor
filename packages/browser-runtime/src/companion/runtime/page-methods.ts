import type { CompanionBrowserRuntime } from "./companion-options";
import { pressedPage } from "./person-send-observer";
import type { CompanionState } from "./companion-state";
import {
  requireBinding,
  releaseBinding,
  moveBinding,
  focusBinding,
  readPageState,
} from "./bindings";
import { stopPersonSendWatch, holdForPerson } from "./person-sends";

/** The open page of one application, and who works in it. */
export function createPageMethods(
  runtime: CompanionState,
): Pick<
  CompanionBrowserRuntime,
  | "isReopenedAccessPage"
  | "hasApplicationPageBinding"
  | "getApplicationPageState"
  | "reopenApplicationPage"
  | "focusApplicationPageBinding"
  | "focusRetainedApplicationPage"
  | "readApplicationPageBinding"
  | "reloadApplicationPageBinding"
  | "forgetClosedApplicationPage"
  | "releaseApplicationPageBinding"
  | "transferApplicationPageBinding"
  | "adoptApplicationPageOwnership"
  | "renameApplicationPageBinding"
  | "armApplicationFormAction"
  | "closeApplicationFormAction"
  | "handApplicationPageToPerson"
  | "noteApplicationPageWithPerson"
  | "readApplicationPageWithPerson"
  | "applyPageMechanics"
  | "installApplyPrepareOnlyGuard"
> {
  return {
    isReopenedAccessPage: (_source, key) =>
      !!runtime.bindings.get(key)?.reopened,
    hasApplicationPageBinding: (_source, key) =>
      Promise.resolve(runtime.bindings.has(key)),
    getApplicationPageState: (source, key) =>
      readPageState(runtime, source, key),
    reopenApplicationPage: (source, key) => readPageState(runtime, source, key),
    focusApplicationPageBinding: (...args) => focusBinding(runtime, ...args),
    focusRetainedApplicationPage: (...args) => focusBinding(runtime, ...args),
    readApplicationPageBinding: (_source, key) =>
      requireBinding(runtime, key).page.readPage(),
    async reloadApplicationPageBinding(_source, key, url) {
      const { page } = requireBinding(runtime, key);
      const result = await page.navigate(
        url ?? (await page.active.currentUrl()),
        { fresh: true },
      );
      if (!result.ok) throw new Error(result.error);
    },
    forgetClosedApplicationPage(_source, key) {
      if (!runtime.bindings.has(key)) return false;
      void releaseBinding(runtime, key, false).catch(() => undefined);
      return true;
    },
    releaseApplicationPageBinding: (_source, key) =>
      releaseBinding(runtime, key),
    transferApplicationPageBinding: (...args) => moveBinding(runtime, ...args),
    adoptApplicationPageOwnership: (...args) => moveBinding(runtime, ...args),
    async renameApplicationPageBinding(source, previous, next) {
      if (!(await moveBinding(runtime, source, previous, next)))
        throw new Error("Application page could not be transferred.");
    },
    armApplicationFormAction(_source, input) {
      return holdForPerson(
        runtime,
        requireBinding(runtime, input.pageBindingKey),
      );
    },
    closeApplicationFormAction(_source, key) {
      const binding = runtime.bindings.get(key);
      if (binding) {
        binding.person = false;
        stopPersonSendWatch(runtime, binding);
      }
      return Promise.resolve();
    },
    handApplicationPageToPerson(_source, key) {
      // The explicit Open path already focused this tab. Background
      // preparations can also yield ownership without selecting it.
      return holdForPerson(runtime, requireBinding(runtime, key));
    },
    noteApplicationPageWithPerson(_source, key) {
      void holdForPerson(runtime, requireBinding(runtime, key));
    },
    async readApplicationPageWithPerson(_source, key, options) {
      const binding = runtime.bindings.get(key);
      if (!binding?.person || binding.working) return null;
      if (!options?.onlyIfSendPressed)
        return requireBinding(runtime, key).page.readPage();
      // Only a press the observer recorded during this hold counts, and it is
      // handed over once: an idle page or an already reported press costs no
      // relay call, however often Job Finder asks.
      const watch = binding.personSends;
      const pressedAt = watch?.pressedAt;
      if (!watch || !pressedAt || pressedAt === watch.reported) return null;
      watch.reported = pressedAt;
      const page = await binding.page.readPage().catch(() => null);
      const url =
        page?.url ?? (binding.page.active.url || watch.pressedOrigin || null);
      if (!url) return null;
      return page
        ? { ...page, sendPressedAt: pressedAt }
        : pressedPage(url, pressedAt);
    },
    applyPageMechanics: () => requireBinding(runtime).page.session,
    installApplyPrepareOnlyGuard: () => Promise.resolve(),
  };
}
