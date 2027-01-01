import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type { ApplicationPageState, JobSource } from "@nestor/contracts";
import type { ActivityState } from "./activity-state";
import { syncNativePreparedForm } from "./prepared-form-sync";

/** The page of one application, and who works in it. */
export function createPageMethods(
  activity: ActivityState,
): Pick<
  BrowserSessionRuntime,
  | "onApplicationSendPressed"
  | "readApplicationPageWithPerson"
  | "releaseApplicationPageBinding"
> {
  return {
    onApplicationSendPressed: (listener) =>
      activity.browser.onApplicationSendPressed(listener),
    async readApplicationPageWithPerson(source, key, options) {
      // Native input records the press independently of the document,
      // including when navigation has already replaced the original form.
      if (
        options?.onlyIfSendPressed &&
        activity.browser.applicationPageWithPerson(key) &&
        !activity.browser.ownerHasSendEvidence(key)
      )
        return null;
      const page = await activity.browser.readApplicationPageWithPerson(key);
      if (!page)
        return (
          (await activity.runtime.readApplicationPageWithPerson?.(
            source,
            key,
            options,
          )) ?? null
        );
      // The person's read sees the page; the automation's read of the same
      // page also heard its upload requests. Carry the server's word on each
      // file across, so a repair is judged by it and not by the page alone.
      // Both reads use the same collector, so one control is the same
      // position, frame handle, id, name and label in each. A file that
      // cannot be tied to exactly one heard control, or a heard read that
      // failed, is unconfirmed: the page alone does not settle it.
      if (!page.controls.some((control) => control.upload)) return page;
      const heard = await activity.runtime
        .readApplicationPageBinding?.(source, key)
        .catch(() => null);
      return {
        ...page,
        controls: page.controls.map((control) => {
          if (!control.upload) return control;
          const same =
            heard?.controls.filter(
              (other) =>
                other.inputType === "file" &&
                other.index === control.index &&
                other.ref === control.ref &&
                other.id === control.id &&
                other.name === control.name &&
                other.label === control.label,
            ) ?? [];
          const network =
            same.length === 1 ? same[0]!.upload?.network : "unconfirmed";
          return network
            ? { ...control, upload: { ...control.upload, network } }
            : control;
        }),
      };
    },
    async releaseApplicationPageBinding(source, key) {
      activity.nativeFormSyncDirty.delete(key);
      try {
        await activity.runtime.releaseApplicationPageBinding?.(source, key);
      } finally {
        activity.applicationSources.delete(key);
        activity.applicationReclaimChecks.delete(key);
        activity.browser.releaseOwnedTabs(key, { finished: true });
      }
    },
  };
}

/** What the runtime under this one can do with an application page. */
export function createOptionalPageMethods(
  activity: ActivityState,
): Partial<
  Pick<
    BrowserSessionRuntime,
    | "transferApplicationPageBinding"
    | "adoptApplicationPageOwnership"
    | "observeApplicationForm"
    | "getApplicationPageState"
    | "handApplicationPageToPerson"
    | "reopenApplicationPage"
    | "hasApplicationPageBinding"
    | "focusApplicationPageBinding"
    | "executeExactlyOneFinalAction"
  >
> {
  return {
    ...(activity.runtime.transferApplicationPageBinding
      ? {
          async transferApplicationPageBinding(
            source: JobSource,
            previousKey: string,
            nextKey: string,
          ) {
            if (activity.browser.ownerHasSendEvidence(previousKey))
              return false;
            const restore =
              await activity.browser.reclaimOwnedTabs(previousKey);
            try {
              if (activity.browser.ownerHasSendEvidence(previousKey)) {
                restore();
                return false;
              }
              const transferred = await activity.runtime
                .transferApplicationPageBinding!(source, previousKey, nextKey);
              if (!transferred) {
                restore();
                return false;
              }
              if (activity.browser.ownerHasSendEvidence(previousKey)) {
                await activity.runtime.renameApplicationPageBinding?.(
                  source,
                  nextKey,
                  previousKey,
                );
                restore();
                return false;
              }
              activity.browser.transferOwnedTabs(previousKey, nextKey);
              activity.browser.completeOwnedTabReclaim(nextKey);
              activity.applicationSources.delete(previousKey);
              activity.applicationSources.set(nextKey, source);
              const priorCheck =
                activity.applicationReclaimChecks.get(previousKey);
              activity.applicationReclaimChecks.delete(previousKey);
              if (priorCheck)
                activity.applicationReclaimChecks.set(nextKey, priorCheck);
              return true;
            } catch (error) {
              restore();
              throw error;
            }
          },
        }
      : {}),
    ...(activity.runtime.renameApplicationPageBinding
      ? {
          async adoptApplicationPageOwnership(
            source: JobSource,
            previousKey: string,
            nextKey: string,
          ) {
            if (
              !activity.browser.getApplicationTabIds(previousKey).length ||
              activity.browser.ownerHasSendEvidence(previousKey)
            )
              return false;
            await activity.runtime.renameApplicationPageBinding!(
              source,
              previousKey,
              nextKey,
            );
            // No await between this recheck and the native ownership move.
            if (
              activity.browser.ownerHasSendEvidence(previousKey) ||
              !activity.browser.getApplicationTabIds(previousKey).length
            ) {
              await activity.runtime.renameApplicationPageBinding!(
                source,
                nextKey,
                previousKey,
              );
              return false;
            }
            activity.browser.transferOwnedTabs(previousKey, nextKey);
            activity.nativeFormSyncDirty.delete(previousKey);
            activity.applicationSources.delete(previousKey);
            activity.applicationSources.set(nextKey, source);
            const priorCheck =
              activity.applicationReclaimChecks.get(previousKey);
            activity.applicationReclaimChecks.delete(previousKey);
            if (priorCheck)
              activity.applicationReclaimChecks.set(nextKey, priorCheck);
            return true;
          },
        }
      : {}),
    ...(activity.runtime.observeApplicationForm
      ? ({
          observeApplicationForm: (source, options) =>
            activity.browser.runAutomation(
              "Reading application",
              undefined,
              () => activity.runtime.observeApplicationForm!(source, options),
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(activity.runtime.getApplicationPageState
      ? {
          getApplicationPageState: (source: JobSource, key: string) =>
            activity.browser.getApplicationTabIds(key).length > 0
              ? Promise.resolve({
                  resultId: key,
                  state: "open" as const,
                  reason: null,
                })
              : activity.runtime.getApplicationPageState!(source, key),
        }
      : {}),
    ...(activity.runtime.handApplicationPageToPerson
      ? ({
          async handApplicationPageToPerson(source, key) {
            const finishNativeHandoff = async (): Promise<boolean> => {
              if (!activity.browser.isApplicationPageHeldByPerson?.(key))
                return false;
              const opened =
                (await activity.browser.ensureApplicationPageOpenForPerson?.(
                  key,
                )) ?? activity.browser.getApplicationTabIds(key).length > 0;
              if (!opened) return false;
              activity.applicationSources.set(key, source);
              activity.runtime.noteApplicationPageWithPerson?.(source, key);
              await syncNativePreparedForm(activity, source, key);
              return true;
            };
            if (await finishNativeHandoff()) return;
            try {
              const result = await activity.runtime
                .handApplicationPageToPerson!(source, key);
              if (!result || result.ok)
                activity.applicationSources.set(key, source);
              return result;
            } catch (error) {
              // Native input can detach CDP mid-handoff while keeping the exact
              // owned tab alive with the person.
              if (await finishNativeHandoff()) return;
              throw error;
            }
          },
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(activity.runtime.reopenApplicationPage
      ? ({
          async reopenApplicationPage(source, key, onProgress) {
            if (showBoundPage(activity, key)) {
              activity.applicationSources.set(key, source);
              onProgress?.({ resultId: key, phase: "ready" });
              return { resultId: key, state: "open", reason: null };
            }
            let readyEmitted = false;
            const state = await activity.runtime.reopenApplicationPage!(
              source,
              key,
              onProgress
                ? (progress) => {
                    if (progress.phase === "ready") {
                      readyEmitted = true;
                      return;
                    }
                    onProgress(progress);
                  }
                : undefined,
            );
            if (state.state === "open") {
              if (showBoundPage(activity, key)) {
                activity.applicationSources.set(key, source);
                if (readyEmitted)
                  onProgress?.({ resultId: key, phase: "ready" });
                return state;
              }
              activity.runtime.forgetClosedApplicationPage?.(source, key);
              activity.browser.releaseOwnedTabs?.(key);
              activity.applicationSources.delete(key);
              activity.applicationReclaimChecks.delete(key);
              const fallback = await activity.runtime
                .getApplicationPageState?.(source, key)
                .catch(() => null);
              const failed: ApplicationPageState =
                fallback && fallback.state !== "open"
                  ? { ...fallback, reason: fallback.reason ?? "reopen_failed" }
                  : {
                      resultId: key,
                      state: "needs_preparing",
                      reason: "reopen_failed",
                    };
              onProgress?.({
                resultId: key,
                phase:
                  failed.state === "needs_preparing"
                    ? "needs_preparing"
                    : "failed",
              });
              return failed;
            }
            return state;
          },
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(activity.runtime.hasApplicationPageBinding
      ? ({
          hasApplicationPageBinding: (source, pageBindingKey) =>
            // A person-held native tab stays live when its automation Page
            // detaches. A CDP-only check otherwise retires the application
            // before its own submit can be observed.
            activity.browser.getApplicationTabIds(pageBindingKey).length > 0
              ? Promise.resolve(true)
              : activity.runtime.hasApplicationPageBinding!(
                  source,
                  pageBindingKey,
                ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(activity.runtime.focusApplicationPageBinding
      ? {
          async focusApplicationPageBinding(source: JobSource, key: string) {
            if (showBoundPage(activity, key)) {
              activity.applicationSources.set(key, source);
              return true;
            }
            const focused = await activity.runtime.focusApplicationPageBinding!(
              source,
              key,
            );
            if (!focused) {
              activity.browser.releaseOwnedTabs(key);
              activity.applicationSources.delete(key);
              activity.applicationReclaimChecks.delete(key);
            } else {
              activity.applicationSources.set(key, source);
            }
            // Reopening can create/adopt a native tab during the await.
            // Show only that exact binding, never the host's current tab.
            return focused && showBoundPage(activity, key);
          },
        }
      : {}),
    ...(activity.runtime.executeExactlyOneFinalAction
      ? ({
          executeExactlyOneFinalAction: (source, input) =>
            activity.browser.runAutomation(
              "Reviewing authorized action",
              input.signal,
              (signal) => {
                if (
                  input.pageBindingKey &&
                  activity.browser.isApplicationPageLent(input.pageBindingKey)
                )
                  throw new Error(
                    "The assistant is editing this application. Wait for the turn to finish before sending.",
                  );
                return activity.runtime.executeExactlyOneFinalAction!(source, {
                  ...input,
                  signal,
                });
              },
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
  };
}

function showBoundPage(activity: ActivityState, key: string): boolean {
  const tabs = activity.browser.getApplicationTabIds(key);
  // A live sign-in popup belongs to the same binding. A detached
  // Playwright page must not cause Open to release the whole draft.
  return tabs.length > 1
    ? activity.browser.focusRetainedApplicationPage(key)
    : tabs.length === 1 && activity.browser.showTab(tabs[0]!);
}
