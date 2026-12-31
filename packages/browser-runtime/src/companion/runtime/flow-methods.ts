import { whileActive } from "../while-active";
import {
  observeCompanionApplicationForm,
  executeCompanionExactlyOneFinalAction,
} from "../companion-submission-hands";
import type { CompanionTabDetachedEvent } from "../companion-transport";
import { offlineDetail } from "./pinned-browser";
import { paused, stopped, withCommandHistory } from "./results";
import type { CompanionBrowserRuntime } from "./companion-options";
import type { CompanionState } from "./companion-state";
import { runExclusively } from "./exclusive";
import {
  requireBinding,
  showPageStatus,
  releaseBinding,
  focusBinding,
  createBinding,
} from "./bindings";
import { stopPersonSendWatch, holdForPerson } from "./person-sends";
import { getPinnedState, ensurePinnedConnected } from "./session-methods";

/** Preparing and sending applications. */
export function createFlowMethods(
  runtime: CompanionState,
): Pick<
  CompanionBrowserRuntime,
  | "executeEasyApply"
  | "openApplicationHandoff"
  | "executeApplicationFlow"
  | "withApplicationPageExecution"
  | "executeExactlyOneFinalAction"
  | "observeApplicationForm"
> {
  return {
    executeEasyApply() {
      const pin = getPinnedState(runtime);
      return Promise.resolve(
        paused(
          !pin.connected || !pin.pinnedBrowserId
            ? offlineDetail(pin)
            : "Start an application with the form preparation workflow.",
        ),
      );
    },
    openApplicationHandoff(source, key, input) {
      return runExclusively(runtime, key, async () => {
        const pin = await ensurePinnedConnected(runtime);
        if (!pin.connected || !pin.pinnedBrowserId)
          throw new Error(offlineDetail(pin));
        if (
          input.companionBrowserId &&
          input.companionBrowserId !== pin.pinnedBrowserId
        )
          throw new Error(
            "Select the browser profile that holds this application, then try again.",
          );
        if (runtime.bindings.has(key))
          return focusBinding(runtime, source, key);
        const controller = new AbortController();
        const binding = await createBinding(
          runtime,
          key,
          pin.pinnedBrowserId,
          input.url,
          controller,
          controller.signal,
        );
        binding.reopened = true;
        await holdForPerson(runtime, binding, true);
        await showPageStatus(runtime, binding, {
          state: "waiting",
          label: "Complete this step",
          detail: input.detail,
          actionLabel: "Continue",
        }).catch(() => undefined);
        return focusBinding(runtime, source, key);
      });
    },
    async executeApplicationFlow(source, input, options) {
      const key = input.applicationPageBindingKey ?? source;
      const initial = getPinnedState(runtime);
      return runExclusively(runtime, key, async () => {
        if (options?.signal?.aborted) return stopped("Application stopped.");
        let pin = getPinnedState(runtime);
        if (
          !pin.connected &&
          pin.pinnedBrowserId &&
          pin.pinnedBrowserId === initial.pinnedBrowserId &&
          runtime.transport.ensurePinnedConnected
        ) {
          pin = await runtime.transport.ensurePinnedConnected({
            signal: options?.signal,
          });
          if (options?.signal?.aborted) return stopped("Application stopped.");
        }
        const browserId = pin.pinnedBrowserId;
        if (
          !browserId ||
          !pin.connected ||
          browserId !== initial.pinnedBrowserId
        )
          return paused(
            offlineDetail(
              pin.pinnedBrowserId === initial.pinnedBrowserId ? pin : initial,
            ),
          );
        const startedAt = new Date().toISOString();
        let binding = runtime.bindings.get(key);
        let preparing = !!binding;
        if (binding && binding.browserId !== browserId)
          return paused(
            "Select the browser profile that holds this application, then try again.",
          );
        if (
          !binding &&
          input.startingUrl &&
          input.applicationPageBindingKey &&
          !input.reopenFromAddress
        )
          return paused(
            "The original application tab is no longer open. Reopen the application to continue.",
          );
        const controller = binding?.controller ?? new AbortController();
        const signal = options?.signal
          ? AbortSignal.any([options.signal, controller.signal])
          : controller.signal;
        try {
          if (!binding) {
            const url =
              input.startingUrl ??
              input.job.applicationUrl ??
              input.job.canonicalUrl;
            binding = await createBinding(
              runtime,
              key,
              browserId,
              url,
              controller,
              signal,
            );
          }
          const current = binding;
          current.reopened = false;
          current.working = true;
          current.person = false;
          stopPersonSendWatch(runtime, current);
          const page = current.page;
          page.setSignal(signal);
          const prepared = await whileActive(signal, async () => {
            await showPageStatus(runtime, current, {
              state: "running",
              label: input.activityLabel || "Working on your application",
            });
            await page.active.quiet();
            await input.prepareTaskLocalCredentials?.({
              session: page.session,
              signal,
            });
            const currentUrl = await page.active.currentUrl();
            signal.throwIfAborted();
            preparing = true;
            return input.prepareApplicationForm({
              session: page.session,
              companion: { state: "active" },
              currentUrl,
              startedAt,
              signal,
            });
          });
          signal.throwIfAborted();
          current.working = false;
          page.setSignal(controller.signal);
          const result = withCommandHistory(runtime, current, prepared);
          try {
            if (
              result.state === "submitted" ||
              result.state === "cancelled" ||
              result.state === "unsupported" ||
              (result.state === "failed" &&
                !current.page.sendAttempted &&
                !input.shouldRetainFailedApplicationPage?.(result))
            ) {
              await releaseBinding(runtime, current.key);
            } else {
              if (result.state === "paused")
                await holdForPerson(runtime, current, true);
              else {
                current.person = false;
                stopPersonSendWatch(runtime, current);
              }
              await page
                .closeAuxiliaryTabs(
                  current.person || result.companionCommandTimeout
                    ? String(page.active.id)
                    : undefined,
                )
                .catch(() => undefined);
              await showPageStatus(
                runtime,
                current,
                (result.state === "paused" &&
                  result.blocker?.code !== "missing_candidate_answer") ||
                  current.page.sendAttempted
                  ? {
                      state: "waiting",
                      label: result.summary,
                      detail: result.blocker?.detail || result.detail,
                      actionLabel: "Continue",
                    }
                  : null,
              );
            }
          } catch {
            // Post-run tab cleanup or status updates must never replace a
            // completed application result or report cleanup as a failed send.
          }
          return result;
        } catch (error) {
          const reason = (
            controller.signal.reason as CompanionTabDetachedEvent | undefined
          )?.reason;
          if (reason === "user_takeover" || reason === "debugger_bar_canceled")
            return stopped("You took over this application.");
          const latest = getPinnedState(runtime);
          if (
            reason === "browser_disconnected" ||
            !latest.connected ||
            latest.pinnedBrowserId !== browserId
          ) {
            // A transport failure can precede the detach event. Do not leave
            // an unusable tab registered or close a tab the person may own.
            if (
              binding &&
              runtime.bindings.get(binding.key) === binding &&
              latest.pinnedBrowserId === browserId
            )
              await releaseBinding(runtime, binding.key, false);
            return paused(offlineDetail(pin));
          }
          const aborted = signal.aborted;
          if (
            !aborted &&
            preparing &&
            binding &&
            error instanceof Error &&
            error.name === "CompanionRpcTimeout"
          ) {
            // A command can time out on one tab while the relay still pings.
            // Preserve the binding and the consumed calls for an explicit retry.
            await showPageStatus(runtime, binding, null).catch(() => undefined);
            return withCommandHistory(runtime, binding, {
              ...paused(error.message),
              state: "failed",
              summary: "Browser command timed out",
              companionCommandTimeout: error.message,
            });
          }
          if (binding && !binding.page.sendAttempted)
            await releaseBinding(runtime, binding.key).catch(() => undefined);
          else if (binding)
            await showPageStatus(runtime, binding, {
              state: "waiting",
              label: "Check your application",
              detail: "Check the site for a receipt before sending again.",
            }).catch(() => undefined);
          if (aborted) return stopped("Application stopped.");
          throw error;
        } finally {
          if (binding) {
            binding.working = false;
            binding.page.setSignal(controller.signal);
          }
        }
      });
    },
    async withApplicationPageExecution(_source, key, operation, signal) {
      return runExclusively(runtime, key, async () => {
        signal?.throwIfAborted();
        requireBinding(runtime, key);
        return operation();
      });
    },
    async executeExactlyOneFinalAction(_source, input) {
      const binding = requireBinding(runtime, input.pageBindingKey);
      if (!binding.working)
        await showPageStatus(runtime, binding, {
          state: "running",
          label: "Working on your application",
        });
      const result = await executeCompanionExactlyOneFinalAction(
        binding.page,
        input,
      );

      if (!binding.working) {
        try {
          if (result.outcome === "submitted")
            await releaseBinding(runtime, binding.key);
          else
            await showPageStatus(
              runtime,
              binding,
              result.outcome === "outcome_uncertain"
                ? {
                    state: "waiting",
                    label: "Check your application",
                    detail:
                      "Check the site for a receipt before sending again.",
                  }
                : null,
            );
        } catch {
          // Post-send cleanup or status updates must never replace the
          // recorded send outcome or report cleanup as a failed send.
        }
      }
      return result;
    },
    observeApplicationForm(_source, options) {
      return observeCompanionApplicationForm(
        requireBinding(runtime, options?.pageBindingKey).page,
        options,
      );
    },
  };
}
