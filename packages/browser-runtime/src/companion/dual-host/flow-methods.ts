import type { ExecuteApplicationFlowInput } from "../../shared/runtime-types";
import { paused } from "../runtime/results";
import type { Host, DualHostBrowserRuntime } from "./dual-host-options";
import { sent, ownedBy, shouldAutoSwitchBlocker } from "./switch-rules";
import {
  type HostRouter,
  keyOf,
  browserOf,
  markSendAttempted,
  trackSends,
  pinAccess,
} from "./host-router";

/** Preparing and sending applications. */
export function createFlowMethods(
  router: HostRouter,
): Pick<
  DualHostBrowserRuntime,
  | "executeEasyApply"
  | "openApplicationHandoff"
  | "executeApplicationFlow"
  | "observeApplicationForm"
  | "executeExactlyOneFinalAction"
  | "withApplicationPageExecution"
> {
  return {
    async executeEasyApply(source, input) {
      const preference = router.getPreference();
      if (preference.mode === "always_external")
        return router.companion.executeEasyApply(source, input);
      return router.builtIn.executeEasyApply(source, input);
    },
    async openApplicationHandoff(source, key, input) {
      const preference = router.getPreference();
      if (
        preference.mode === "built_in_only" ||
        (preference.mode === "auto_switch_on_issue" &&
          !input.companionBrowserId)
      )
        return false;
      const access = pinAccess(router, preference);
      const pin = await access.ensureOnline();
      if (!pin?.pinnedBrowserId || !router.companion.openApplicationHandoff)
        throw new Error(access.unavailable());
      const opened = await router.companion.openApplicationHandoff(
        source,
        key,
        {
          ...input,
          companionBrowserId: input.companionBrowserId ?? pin.pinnedBrowserId,
        },
      );
      if (!opened)
        throw new Error(
          "Could not reopen the application in the paired browser.",
        );
      router.bindingHost.set(key, "companion");
      return true;
    },
    async executeApplicationFlow(source, input, options) {
      const key = input.applicationPageBindingKey ?? source;
      const preference = router.getPreference();
      const mode = preference.mode;
      const selectedBrowser = preference.pinnedBrowserId;
      const existing = router.bindingHost.get(key);
      const owner =
        existing ??
        (mode === "always_external" ||
        (mode === "auto_switch_on_issue" && input.companionBrowserId)
          ? "companion"
          : "built_in");
      const run = (which: Host, flow: ExecuteApplicationFlowInput) => {
        router.bindingHost.set(key, which);
        return router.scope.run(key, () =>
          router.hosts[which].executeApplicationFlow(source, flow, options),
        );
      };
      const { online, ensureOnline, unavailable } = pinAccess(
        router,
        preference,
        options?.signal,
      );
      if (owner === "companion") {
        if (options?.signal?.aborted)
          return {
            ...paused("Application stopped."),
            summary: "Application stopped.",
            state: "cancelled",
            nextActionLabel: null,
          };
        const pin = await ensureOnline();
        if (!pin?.pinnedBrowserId) {
          if (options?.signal?.aborted)
            return {
              ...paused("Application stopped."),
              summary: "Application stopped.",
              state: "cancelled",
              nextActionLabel: null,
            };
          return {
            ...paused(unavailable()),
            ...(input.companionBrowserId
              ? { companionBrowserId: input.companionBrowserId }
              : {}),
          };
        }
        if (
          input.companionBrowserId &&
          input.companionBrowserId !== pin.pinnedBrowserId
        )
          return {
            ...paused(
              "Select the browser profile that holds this application, then try again.",
            ),
            companionBrowserId: input.companionBrowserId,
          };
        return ownedBy(await run("companion", input), pin.pinnedBrowserId);
      }
      const request: { entryUrl?: string | null; settledPress?: symbol } = {};
      const result = await run(
        "built_in",
        trackSends(
          router,
          input,
          key,
          mode === "auto_switch_on_issue" && preference.pinnedBrowserId
            ? {
                state: "available",
                requestContinuation(decision) {
                  if (decision === "keep_page") {
                    markSendAttempted(router, key);
                    return;
                  }
                  const { entryUrl, afterFailedSend } = decision;
                  request.entryUrl = entryUrl;
                  const press = router.sendAttempted.get(key);
                  if (afterFailedSend && typeof press === "symbol")
                    request.settledPress = press;
                },
              }
            : undefined,
        ),
      );
      if (sent(result)) markSendAttempted(router, key);
      const maySwitch = () =>
        router.getPreference().mode === "auto_switch_on_issue" &&
        router.getPreference().pinnedBrowserId === selectedBrowser &&
        router.sendAttempted.get(key) === request.settledPress &&
        !options?.signal?.aborted &&
        router.bindingHost.get(key) === "built_in";
      if (
        mode !== "auto_switch_on_issue" ||
        !shouldAutoSwitchBlocker(result.blocker) ||
        // After a recorded failure the model may request a fresh browser
        // for a step that didn't render. A blank page isn't a server refusal.
        (request.settledPress &&
          result.blocker.code !== "browser_blocked" &&
          result.blocker.userActionKind !== "captcha") ||
        !maySwitch() ||
        result.state === "cancelled" ||
        result.state === "unsupported"
      )
        return result;
      const offline = (note = unavailable()) => {
        return {
          ...result,
          detail: result.detail + " " + note,
          blocker: result.blocker
            ? {
                ...result.blocker,
                detail: [result.blocker.detail, note].filter(Boolean).join(" "),
              }
            : null,
        };
      };
      const pin = await ensureOnline().catch(() => null);
      if (!maySwitch()) return result;
      if (!pin?.pinnedBrowserId) return offline();
      const browserId = pin.pinnedBrowserId;
      const reason = result.blocker.code;
      const current = () =>
        maySwitch() && online()?.pinnedBrowserId === browserId;
      // Keep the embedded form bound until the paired profile has actually
      // opened and attached its tab. Never restart preparation on a failed
      // switch or route a late send from the old page to the new browser.
      let switched = false;
      let switchedAt = "";
      try {
        const next = await router.scope.run(key, () =>
          router.companion.executeApplicationFlow(
            source,
            {
              ...input,
              startingUrl:
                request.entryUrl ??
                input.job.applicationUrl ??
                input.job.canonicalUrl,
              reopenFromAddress: true,
              async prepareApplicationForm(args) {
                if (!current()) throw new Error("Browser switch interrupted.");
                if (input.applicationPageBindingKey)
                  await router.builtIn.releaseApplicationPageBinding?.(
                    source,
                    key,
                  );
                if (!current()) throw new Error("Browser switch interrupted.");
                router.bindingHost.set(key, "companion");
                switched = true;
                switchedAt = new Date().toISOString();
                await router.onAutoSwitch?.({
                  applicationPageBindingKey: input.applicationPageBindingKey,
                  reason,
                  browserId,
                  browserName: pin.browserName,
                  profileLabel: pin.profileLabel,
                });
                args.signal?.throwIfAborted();
                return input.prepareApplicationForm({
                  ...args,
                  companion: { state: "active", previous: result },
                });
              },
            },
            options,
          ),
        );
        if (!switched)
          return next.state === "cancelled" ? next : offline(next.detail);
        return {
          ...ownedBy(next, browserId),
          checkpoints: [
            ...result.checkpoints,
            {
              id: `companion_switch_${key}`,
              at: switchedAt,
              label: "Opened in the paired browser",
              detail: result.detail,
              state: result.state,
              visualEvidence: [],
            },
            ...next.checkpoints.map((checkpoint) => ({
              ...checkpoint,
              id: "companion_" + checkpoint.id,
            })),
          ],
          modelUse: [...result.modelUse, ...next.modelUse],
          stepReceipts: [
            ...(result.stepReceipts ?? []),
            ...(next.stepReceipts ?? []),
          ],
          externalWrites: [
            ...(result.externalWrites ?? []),
            ...(next.externalWrites ?? []),
          ],
        };
      } catch (error) {
        if (switched) throw error;
        if (!maySwitch()) return result;
        if (error instanceof Error && error.name === "CompanionRpcTimeout")
          return {
            ...offline(error.message),
            companionCommandTimeout: error.message,
          };
        return offline(
          online()
            ? "Companion could not open the application. Try again in the selected browser profile."
            : unavailable(),
        );
      }
    },
    observeApplicationForm(source, options) {
      const owner = browserOf(router, source, options?.pageBindingKey);
      if (!owner.observeApplicationForm)
        throw new Error("The application page cannot be observed.");
      return owner.observeApplicationForm(source, options);
    },
    executeExactlyOneFinalAction(source, input) {
      const key = keyOf(router, source, input.pageBindingKey);
      const owner = browserOf(router, source, key);
      if (!owner.executeExactlyOneFinalAction)
        throw new Error("The application page cannot be pressed.");
      if (owner === router.builtIn) markSendAttempted(router, key);
      return owner.executeExactlyOneFinalAction(source, input);
    },
    withApplicationPageExecution(source, key, operation, signal) {
      const owner = browserOf(router, source, key);
      return router.scope.run(key, () =>
        owner.withApplicationPageExecution
          ? owner.withApplicationPageExecution(source, key, operation, signal)
          : operation(),
      );
    },
  };
}
