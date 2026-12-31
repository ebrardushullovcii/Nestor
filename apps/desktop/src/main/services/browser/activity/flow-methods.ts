import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { describeApplicationPreparationProgress } from "@nestor/job-finder/application-preparation-progress";
import {
  WAITING_PAGE_ENDS,
  isQuestionOnlyWait,
  waitingPageReclaimCheck,
} from "./waiting-page-rules";
import type { ActivityState } from "./activity-state";
import {
  ownedTab,
  generateOwnedAccount,
  resolveOwnedAccount,
  prepareOwnedCredentials,
} from "./owned-tabs";
import { flagResult } from "./attention";

/** Preparing applications. */
export function createFlowMethods(
  activity: ActivityState,
): Pick<BrowserSessionRuntime, "executeEasyApply" | "executeApplicationFlow"> {
  return {
    executeEasyApply: (source, input) =>
      activity.browser.runAutomation("Preparing application", undefined, () =>
        activity.runtime
          .executeEasyApply(source, input)
          .then((...args) => flagResult(activity, ...args)),
      ),
    executeApplicationFlow: (source, input, options) =>
      activity.browser.runAutomation(
        input.activityLabel ?? "Preparing application",
        options?.signal,
        (signal, updateActivity, claimPage, claimedTabs) => {
          let retainedFailure = false;
          return activity.runtime
            .executeApplicationFlow(
              source,
              {
                ...input,
                shouldRetainFailedApplicationPage: (result) => {
                  retainedFailure =
                    input.shouldRetainFailedApplicationPage?.(result) === true;
                  return retainedFailure;
                },
                prepareApplicationForm: (formInput) =>
                  input.prepareApplicationForm({
                    ...formInput,
                    session: {
                      ...formInput.session,
                      prepareBrowserCredentials: (url) =>
                        prepareOwnedCredentials(activity, claimedTabs, url),
                      generateAccountCredential: async ({
                        username,
                        passwordRefs,
                      }) => {
                        const raw = await formInput.session.readPage();
                        const targets = passwordRefs.flatMap((ref) => {
                          const c = raw.controls.find(
                            (entry) => (entry.ref ?? `c${entry.index}`) === ref,
                          );
                          return c
                            ? [
                                {
                                  controlIndex: c.index,
                                  id: c.id,
                                  name: c.name,
                                  ...(c.frame ? { frame: c.frame } : {}),
                                },
                              ]
                            : [];
                        });
                        return targets.length === passwordRefs.length
                          ? generateOwnedAccount(activity, claimedTabs, {
                              url: raw.url ?? "",
                              username,
                              targets,
                            })
                          : {
                              ok: false,
                              credentialId: null,
                              origin: null,
                              username,
                              message:
                                "A named password field changed; observe again.",
                            };
                      },
                      resolveAccountCredential: (input) =>
                        resolveOwnedAccount(activity, claimedTabs, input),
                      listAccountDrafts: async () => {
                        const raw = await formInput.session.readPage();
                        const tab = await ownedTab(
                          activity,
                          claimedTabs,
                          raw.url ?? "",
                        );
                        return tab
                          ? activity.browser.listAccountDrafts(tab.id)
                          : activity.missingTab;
                      },
                      fillAccountDraft: async (ref, credentialId) => {
                        const raw = await formInput.session.readPage();
                        const control = raw.controls.find(
                          (c) => (c.ref ?? `c${c.index}`) === ref,
                        );
                        const tab = await ownedTab(
                          activity,
                          claimedTabs,
                          raw.url ?? "",
                        );
                        return control && tab
                          ? activity.browser.fillAccountDraft(
                              tab.id,
                              credentialId,
                              {
                                controlIndex: control.index,
                                id: control.id,
                                name: control.name,
                                ...(control.frame
                                  ? { frame: control.frame }
                                  : {}),
                              },
                            )
                          : false;
                      },
                      listSavedCredentials: async () => {
                        const raw = await formInput.session.readPage();
                        const tab = await ownedTab(
                          activity,
                          claimedTabs,
                          raw.url ?? "",
                        );
                        return tab
                          ? activity.browser.listAgentCredentials(tab.id)
                          : activity.missingTab;
                      },
                      fillSavedCredential: async (ref, credentialId) => {
                        const raw = await formInput.session.readPage();
                        const control = raw.controls.find(
                          (c) => (c.ref ?? `c${c.index}`) === ref,
                        );
                        if (!control) return false;
                        const tab = await ownedTab(
                          activity,
                          claimedTabs,
                          raw.url ?? "",
                        );
                        return tab
                          ? activity.browser.fillAgentCredential(
                              tab.id,
                              credentialId,
                              {
                                controlIndex: control.index,
                                id: control.id,
                                name: control.name,
                                ...(control.frame
                                  ? { frame: control.frame }
                                  : {}),
                              },
                            )
                          : false;
                      },
                    },
                    onProgress: (progress) =>
                      updateActivity(
                        input.activityLabel ??
                          `Preparing application: ${describeApplicationPreparationProgress(progress.note)}`,
                      ),
                  }),
              },
              {
                ...options,
                signal,
                onAutomationPage: async (page) => {
                  claimPage(page);
                  await claimedTabs();
                },
              },
            )
            .then(async (result) => {
              const tabs = await claimedTabs();
              const key = input.applicationPageBindingKey;
              const keptFailure =
                result.state === "failed" &&
                !signal.aborted &&
                retainedFailure &&
                !!key &&
                (await activity.runtime
                  .hasApplicationPageBinding?.(source, key)
                  .catch(() => false)) === true;
              for (const tabId of tabs)
                activity.browser.setApplicationTabLabel(
                  tabId,
                  input.job.title,
                  input.job.company,
                  input.job.location,
                  input.applicationPageBindingKey?.slice(-6),
                );
              if (
                (result.state === "failed" && !keptFailure) ||
                result.state === "submitted" ||
                result.state === "cancelled" ||
                result.state === "unsupported"
              )
                activity.browser.markFinishedTabs(tabs);
              // Every page left waiting on the person counts toward the
              // live limit: Ready forms and pages stopped at Needs you.
              // Register source + reclaim eligibility before marking prepared
              // so an immediate reclaim pass never observes missing metadata.
              if (
                input.applicationPageBindingKey &&
                (!WAITING_PAGE_ENDS.has(result.state) || keptFailure)
              ) {
                const key = input.applicationPageBindingKey;
                activity.applicationSources.set(key, source);
                activity.applicationReclaimChecks.set(
                  key,
                  waitingPageReclaimCheck(input, result),
                );
                // Keep the newest paused forms within the person's waiting
                // tab limit. Mixed forms depend on their original tab, and
                // native forms need a spare tab to verify an exact refill.
                const marked =
                  isQuestionOnlyWait(result) &&
                  !activity.runtime.hasSavedApplicationForm?.(source, key)
                    ? activity.browser.markPreparedForm(key, {
                        questionOnly: true,
                      })
                    : activity.browser.markPreparedForm(key);
                if (!marked) {
                  activity.applicationSources.delete(key);
                  activity.applicationReclaimChecks.delete(key);
                }
              }
              const attentionTabId =
                (key
                  ? activity.browser.retainedApplicationTab?.(key)
                  : undefined) ??
                tabs.at(-1) ??
                null;
              return flagResult(
                activity,
                result,
                attentionTabId,
                input.job.company,
              );
            });
        },
        { owner: input.applicationPageBindingKey ?? null },
      ),
  };
}
