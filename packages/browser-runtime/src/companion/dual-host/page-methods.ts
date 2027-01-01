import type { DualHostBrowserRuntime } from "./dual-host-options";
import { type HostRouter, hostOf, browserOf, moveBinding } from "./host-router";

/** The page of one application, in the browser that holds it. */
export function createPageMethods(
  router: HostRouter,
): Pick<
  DualHostBrowserRuntime,
  | "isReopenedAccessPage"
  | "hasApplicationPageBinding"
  | "hasSavedApplicationForm"
  | "getApplicationPageState"
  | "reopenApplicationPage"
  | "hibernateApplicationPageBinding"
  | "forgetClosedApplicationPage"
  | "focusApplicationPageBinding"
  | "focusRetainedApplicationPage"
  | "readApplicationPageBinding"
  | "reloadApplicationPageBinding"
  | "armApplicationFormAction"
  | "closeApplicationFormAction"
  | "handApplicationPageToPerson"
  | "noteApplicationPageWithPerson"
  | "persistNativePreparedForm"
  | "readApplicationPageWithPerson"
  | "releaseApplicationPageBinding"
  | "transferApplicationPageBinding"
  | "adoptApplicationPageOwnership"
  | "renameApplicationPageBinding"
  | "applyPageMechanics"
  | "installApplyPrepareOnlyGuard"
> {
  return {
    isReopenedAccessPage(source, key) {
      return (
        browserOf(router, source, key).isReopenedAccessPage?.(source, key) ??
        false
      );
    },
    async hasApplicationPageBinding(source, key) {
      return (
        (await browserOf(router, source, key).hasApplicationPageBinding?.(
          source,
          key,
        )) ?? false
      );
    },
    hasSavedApplicationForm(source, key) {
      return (
        browserOf(router, source, key).hasSavedApplicationForm?.(source, key) ??
        false
      );
    },
    async getApplicationPageState(source, key) {
      return (
        (await browserOf(router, source, key).getApplicationPageState?.(
          source,
          key,
        )) ?? {
          state: "needs_preparing",
          reason: "no_snapshot",
          resultId: key,
        }
      );
    },
    async reopenApplicationPage(source, key, progress) {
      return (
        (await browserOf(router, source, key).reopenApplicationPage?.(
          source,
          key,
          progress,
        )) ?? { state: "needs_preparing", reason: "no_snapshot", resultId: key }
      );
    },
    async hibernateApplicationPageBinding(source, key, canDiscard) {
      return (
        (await browserOf(router, source, key).hibernateApplicationPageBinding?.(
          source,
          key,
          canDiscard,
        )) ?? false
      );
    },
    forgetClosedApplicationPage(source, key) {
      const closed =
        browserOf(router, source, key).forgetClosedApplicationPage?.(
          source,
          key,
        ) ?? false;
      if (closed) router.bindingHost.delete(key);
      return closed;
    },
    async focusApplicationPageBinding(source, key) {
      return (
        (await browserOf(router, source, key).focusApplicationPageBinding?.(
          source,
          key,
        )) ?? false
      );
    },
    async focusRetainedApplicationPage(source, key) {
      return (
        (await browserOf(router, source, key).focusRetainedApplicationPage?.(
          source,
          key,
        )) ?? false
      );
    },
    async readApplicationPageBinding(source, key) {
      const owner = browserOf(router, source, key);
      if (!owner.readApplicationPageBinding)
        throw new Error("The application tab is no longer available.");
      return owner.readApplicationPageBinding(source, key);
    },
    async reloadApplicationPageBinding(source, key, url) {
      await browserOf(router, source, key).reloadApplicationPageBinding?.(
        source,
        key,
        url,
      );
    },
    async armApplicationFormAction(source, input) {
      await browserOf(
        router,
        source,
        input.pageBindingKey,
      ).armApplicationFormAction?.(source, input);
    },
    async closeApplicationFormAction(source, key) {
      await browserOf(router, source, key).closeApplicationFormAction?.(
        source,
        key,
      );
    },
    async handApplicationPageToPerson(source, key) {
      return browserOf(router, source, key).handApplicationPageToPerson?.(
        source,
        key,
      );
    },
    noteApplicationPageWithPerson(source, key) {
      browserOf(router, source, key).noteApplicationPageWithPerson?.(
        source,
        key,
      );
    },
    async persistNativePreparedForm(source, key, input) {
      await browserOf(router, source, key).persistNativePreparedForm?.(
        source,
        key,
        input,
      );
    },
    async readApplicationPageWithPerson(source, key, options) {
      return (
        (await browserOf(router, source, key).readApplicationPageWithPerson?.(
          source,
          key,
          options,
        )) ?? null
      );
    },
    async releaseApplicationPageBinding(source, key) {
      const owner = browserOf(router, source, key);
      await owner.releaseApplicationPageBinding?.(source, key);
      if (owner === browserOf(router, source, key))
        router.bindingHost.delete(key);
    },
    async transferApplicationPageBinding(source, previous, next) {
      const owner = hostOf(router, source, previous);
      const ok =
        (await router.hosts[owner].transferApplicationPageBinding?.(
          source,
          previous,
          next,
        )) ?? false;
      if (ok) moveBinding(router, previous, next, owner);
      return ok;
    },
    async adoptApplicationPageOwnership(source, previous, next) {
      const owner = hostOf(router, source, previous);
      const ok =
        (await router.hosts[owner].adoptApplicationPageOwnership?.(
          source,
          previous,
          next,
        )) ?? false;
      if (ok) moveBinding(router, previous, next, owner);
      return ok;
    },
    async renameApplicationPageBinding(source, previous, next) {
      const owner = hostOf(router, source, previous);
      await router.hosts[owner].renameApplicationPageBinding?.(
        source,
        previous,
        next,
      );
      moveBinding(router, previous, next, owner);
    },
    applyPageMechanics(source) {
      const owner = browserOf(router, source);
      if (!owner.applyPageMechanics)
        throw new Error("Application page is unavailable.");
      return owner.applyPageMechanics(source);
    },
    async installApplyPrepareOnlyGuard(source, input) {
      await browserOf(router, source).installApplyPrepareOnlyGuard?.(
        source,
        input,
      );
    },
  };
}
