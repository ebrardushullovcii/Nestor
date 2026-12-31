import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
  ExecuteApplicationFlowInput,
  OpenBrowserSessionOptions,
} from "@nestor/browser-runtime";
import type {
  ApplicationPageState,
  BrowserGenerateAccountInput,
  BrowserResolveAccountInput,
  ApplyExecutionResult,
  BrowserSessionState,
  DiscoveryRunResult,
  JobSource,
  PreparedFormSnapshot,
} from "@nestor/contracts";
import {
  PREPARED_FORM_FIELDS_SELECTOR,
  classifySourceAccess,
  collectPreparedFormInDocument,
  collectVisibleAccessSignals,
  finalizePreparedFormCapture,
  type RawPreparedFormCapture,
  type VisibleAccessSignals,
} from "@nestor/browser-runtime";
import { describeApplicationPreparationProgress } from "@nestor/job-finder/application-preparation-progress";
import { browserDisplayUrl } from "./browser-navigation";
import type { EmbeddedBrowser } from "./embedded-browser";
import { canReclaimWaitingForm } from "./waiting-form-memory";
import type {
  ClaimAutomationPage,
  ClaimedAutomationTabs,
} from "./embedded/run-automation";

// The same read the runtime runs through Playwright, run directly in one tab.
const VISIBLE_ACCESS_SIGNALS_SCRIPT = `(${collectVisibleAccessSignals.toString()})()`;
const CAPTURE_PREPARED_FORM_SCRIPT = `(${collectPreparedFormInDocument.toString()})(${JSON.stringify(PREPARED_FORM_FIELDS_SELECTOR)})`;
// An application attempt in these states leaves no page waiting on the person.
const WAITING_PAGE_ENDS = new Set<string>([
  "failed",
  "submitted",
  "cancelled",
  "unsupported",
]);

function hasLiveSiteBlocker(result: ApplyExecutionResult): boolean {
  return (
    result.blocker !== null &&
    result.blocker.code !== "missing_candidate_answer"
  );
}

/**
 * Paused only on Needs you answers or an eligibility choice: no step on the
 * page, no send. The person answers in Needs you and the form refills on
 * resume, so its page closes as soon as it can be reclaimed safely.
 */
function isQuestionOnlyWait(result: ApplyExecutionResult): boolean {
  return (
    result.state === "paused" &&
    result.outcome === null &&
    result.submittedAt === null &&
    !hasLiveSiteBlocker(result)
  );
}

// Do not pin the whole execution input (artifacts, tools and callbacks)
// for the lifetime of a waiting page. Only a live check needs the result.
function waitingPageReclaimCheck(
  { canReclaimWaitingPage, restorableByRefill }: ExecuteApplicationFlowInput,
  result: ApplyExecutionResult,
): () => boolean {
  const eligible = canReclaimWaitingForm({
    state: result.state,
    sendOutcome: result.outcome,
    hasUnrecoverableBlocker: hasLiveSiteBlocker(result),
    hasRecoverableState:
      Boolean(canReclaimWaitingPage) ||
      restorableByRefill === true ||
      (restorableByRefill !== false && result.state === "ready"),
  });
  if (!eligible) return () => false;
  return canReclaimWaitingPage
    ? () => canReclaimWaitingPage(result)
    : () => true;
}

function tabOriginKey(url: string): string | null {
  try {
    return `${new URL(url).origin}/`;
  } catch {
    return null;
  }
}

/**
 * The tab a source-access check reads: the parked tab while it is open,
 * otherwise the only open tab on the expected site (none when two share it).
 */
export function resolveSourceAccessProbeTab(
  tabs: ReadonlyArray<{ id: string; url: string }>,
  input: { expectedOrigin: string; tabId?: string | null | undefined },
): string | null {
  if (input.tabId && tabs.some((tab) => tab.id === input.tabId))
    return input.tabId;
  const sameSite = tabs.filter(
    (tab) => tabOriginKey(tab.url) === input.expectedOrigin,
  );
  return sameSite.length === 1 ? sameSite[0]!.id : null;
}

/**
 * Desktop activity/lifecycle adapter; workflow and authority remain in the
 * runtime. When a run stops because only the user can continue (sign-in, a
 * human-verification challenge), the browser keeps that page and asks for
 * attention so the launcher can show it; the runtime never enters credentials.
 */
export function withEmbeddedBrowserActivity(
  runtime: BrowserSessionRuntime,
  browser: EmbeddedBrowser,
): BrowserSessionRuntime {
  const applicationSources = new Map<string, JobSource>();
  const applicationReclaimChecks = new Map<string, () => boolean>();
  const nativeFormSyncInFlight = new Map<string, Promise<void>>();
  const nativeFormSyncDirty = new Set<string>();
  const runNativePreparedFormSyncOnce = async (
    source: JobSource,
    key: string,
  ): Promise<void> => {
    if (!runtime.persistNativePreparedForm) return;
    if (browser.ownerHasSendEvidence?.(key)) {
      await runtime.persistNativePreparedForm(source, key, { status: "sent" });
      return;
    }
    if (!browser.isApplicationPageHeldByPerson?.(key)) return;
    const captured =
      await browser.captureNativePreparedForm?.<RawPreparedFormCapture>(
        key,
        CAPTURE_PREPARED_FORM_SCRIPT,
      );
    if (browser.ownerHasSendEvidence?.(key)) {
      await runtime.persistNativePreparedForm(source, key, { status: "sent" });
      return;
    }
    if (!captured || captured.status === "unavailable") return;
    if (captured.status === "unsupported") {
      await runtime.persistNativePreparedForm(source, key, {
        status: "unsupported",
      });
      return;
    }
    let snapshot: PreparedFormSnapshot | null;
    try {
      snapshot = finalizePreparedFormCapture(captured.value);
    } catch {
      return;
    }
    if (!snapshot) return;
    if (browser.ownerHasSendEvidence?.(key)) {
      await runtime.persistNativePreparedForm(source, key, { status: "sent" });
      return;
    }
    await runtime.persistNativePreparedForm(source, key, {
      status: "captured",
      snapshot,
    });
  };
  const syncNativePreparedForm = async (
    source: JobSource,
    key: string,
  ): Promise<void> => {
    if (!runtime.persistNativePreparedForm) return;
    const existing = nativeFormSyncInFlight.get(key);
    if (existing) {
      nativeFormSyncDirty.add(key);
      await existing;
      return;
    }
    const loop = (async () => {
      do {
        nativeFormSyncDirty.delete(key);
        await runNativePreparedFormSyncOnce(source, key);
      } while (nativeFormSyncDirty.has(key));
    })().finally(() => {
      if (nativeFormSyncInFlight.get(key) === loop)
        nativeFormSyncInFlight.delete(key);
    });
    nativeFormSyncInFlight.set(key, loop);
    await loop;
  };
  const ownedTab = async (
    claimedTabs: () => Promise<string[]>,
    url: string,
  ) => {
    const owned = new Set(await claimedTabs());
    const displayUrl = browserDisplayUrl(url);
    return browser
      .getState()
      .tabs.find(
        (tab) => owned.has(tab.id) && browserDisplayUrl(tab.url) === displayUrl,
      );
  };
  const missingTab = {
    available: false,
    credentials: [],
    message: "The owned account tab is unavailable.",
  };
  const generateOwnedAccount = async (
    claimedTabs: () => Promise<string[]>,
    input: BrowserGenerateAccountInput,
  ) => {
    const tab = await ownedTab(claimedTabs, input.url);
    return tab
      ? browser.generateAccountCredential(tab.id, input.username, input.targets)
      : {
          ok: false,
          credentialId: null,
          origin: null,
          username: input.username,
          message: "The owned account tab is unavailable; observe again.",
        };
  };
  const resolveOwnedAccount = async (
    claimedTabs: () => Promise<string[]>,
    input: BrowserResolveAccountInput,
  ) => {
    for (const tabId of await claimedTabs())
      if (browser.resolveAccountCredential(tabId, input)) return true;
    return false;
  };
  const prepareOwnedCredentials = async (
    claimedTabs: () => Promise<string[]>,
    url: string,
  ): Promise<boolean> => {
    const owned = new Set(await claimedTabs());
    // UI tabs omit queries/fragments; compare the observed URL the same way.
    // The vault still checks the live document, form and saved exact origin.
    const displayUrl = browserDisplayUrl(url);
    if (!displayUrl || displayUrl === "about:blank") return false;
    const matches = browser
      .getState()
      .tabs.filter(
        (tab) => owned.has(tab.id) && browserDisplayUrl(tab.url) === displayUrl,
      );
    if (matches.length !== 1) return false;
    return (
      browser.prepareAgentCredentials?.(matches[0]!.id).catch(() => false) ??
      false
    );
  };

  const pageHost = (
    claimPage: ClaimAutomationPage,
    claimedTabs: ClaimedAutomationTabs,
    onTab?: (tabId: string) => void,
  ) =>
    ({
      onAutomationPage: async (page) => {
        claimPage(page);
        const tabs = await claimedTabs();
        if (onTab && tabs[0]) {
          onTab(tabs[0]);
          onTab = undefined;
        }
      },
      prepareBrowserCredentials: (url) =>
        prepareOwnedCredentials(claimedTabs, url),
      generateAccountCredential: (input) =>
        generateOwnedAccount(claimedTabs, input),
      resolveAccountCredential: (input) =>
        resolveOwnedAccount(claimedTabs, input),
      listAccountDrafts: async (url) => {
        const tab = await ownedTab(claimedTabs, url);
        return tab ? browser.listAccountDrafts(tab.id) : missingTab;
      },
      fillAccountDraft: async ({ url, target, credentialId }) => {
        const tab = await ownedTab(claimedTabs, url);
        return tab
          ? browser.fillAccountDraft(tab.id, credentialId, target)
          : false;
      },
      listSavedCredentials: async (url) => {
        const tab = await ownedTab(claimedTabs, url);
        return tab ? browser.listAgentCredentials(tab.id) : missingTab;
      },
      fillSavedCredential: async ({ url, target, credentialId }) => {
        const tab = await ownedTab(claimedTabs, url);
        return tab
          ? browser.fillAgentCredential(tab.id, credentialId, target)
          : false;
      },
    }) satisfies Partial<AgentDiscoveryOptions>;

  if (
    runtime.forgetClosedApplicationPage ||
    runtime.clearApplicationPageRecovery
  ) {
    browser.setApplicationTabsClosedHandler((owner) => {
      if (owner === null) {
        runtime.clearApplicationPageRecovery?.();
        applicationSources.clear();
        applicationReclaimChecks.clear();
        nativeFormSyncDirty.clear();
        return;
      }
      nativeFormSyncDirty.delete(owner);
      const source = applicationSources.get(owner);
      if (source && runtime.forgetClosedApplicationPage?.(source, owner)) {
        applicationSources.delete(owner);
        applicationReclaimChecks.delete(owner);
      }
    });
  }
  if (runtime.persistNativePreparedForm) {
    browser.setPreparedFormPersister?.((owner) =>
      syncNativePreparedForm(
        applicationSources.get(owner) ?? "target_site",
        owner,
      ),
    );
  }
  if (runtime.hibernateApplicationPageBinding) {
    browser.setPreparedFormReclaimer(async (owner, canDiscard) => {
      const source = applicationSources.get(owner);
      const allowReclaim = applicationReclaimChecks.get(owner);
      if (!source || (allowReclaim && !allowReclaim())) return false;
      return runtime.hibernateApplicationPageBinding!(source, owner, () => {
        const currentCheck = applicationReclaimChecks.get(owner);
        return (
          canDiscard() &&
          applicationSources.get(owner) === source &&
          (!allowReclaim || allowReclaim()) &&
          (!currentCheck || currentCheck())
        );
      });
    });
  }
  const flagSession = (session: BrowserSessionState): BrowserSessionState => {
    if (session.status === "login_required")
      browser.requestAttention({
        kind: "sign_in",
        title: "Sign in to continue",
        detail:
          "This site needs you to sign in. Your password stays with you; the agent picks up again afterwards.",
      });
    return session;
  };
  const flagResult = (
    result: ApplyExecutionResult,
    tabId?: string | null,
    siteLabel?: string,
  ): ApplyExecutionResult => {
    // Only a page left waiting on the person asks for them. A failed run's
    // blocker (a stuck form, a dropped model call) or an own_browser handoff
    // is closing its tab; a banner saying the page needs a human misreports it.
    if (WAITING_PAGE_ENDS.has(result.state)) return result;
    const code = result.blocker?.code;
    if (code === "browser_blocked") return result;
    const userActionKind = result.blocker?.userActionKind ?? null;
    const detail =
      result.blocker?.summary?.trim() ||
      result.blocker?.detail?.trim() ||
      result.summary?.trim() ||
      "";
    if (
      code === "site_login_required" ||
      userActionKind === "login" ||
      userActionKind === "signup" ||
      userActionKind === "existing_account_choice"
    )
      browser.requestAttention(
        {
          kind: "sign_in",
          title: siteLabel
            ? `Sign in to continue: ${siteLabel}`.slice(0, 160)
            : "Sign in to continue",
          detail:
            "This application needs you to sign in. Your password stays with you; Job Finder carries on by itself once you're in.",
        },
        tabId,
      );
    else if (
      (code === "requires_manual_review" ||
        userActionKind === "captcha" ||
        userActionKind === "mfa" ||
        userActionKind === "email_verification" ||
        userActionKind === "manual_upload" ||
        userActionKind === "other") &&
      detail
    )
      browser.requestAttention(
        {
          kind: "challenge",
          title: "This page needs a human",
          detail,
        },
        tabId,
      );
    return result;
  };
  const attachParkedTab = (
    result: DiscoveryRunResult,
    claimedTabIds: readonly string[] = [],
    siteLabel = result.querySummary,
  ): DiscoveryRunResult => {
    const parked = result.agentMetadata?.parkedTab;
    if (!parked) return result;
    // The run's own tab is the parked one: the runtime leaves it open, and
    // the tab it claimed through the automation connection is that page.
    // A displayed URL can also belong to a draft or another person's tab.
    // Use it only to distinguish pages inside this operation's own claim.
    const state = browser.getState();
    const parkedDisplayUrl = browserDisplayUrl(parked.url);
    const claimed = state.tabs.filter((candidate) =>
      claimedTabIds.includes(candidate.id),
    );
    const tab =
      claimed.find((candidate) => candidate.url === parkedDisplayUrl) ??
      claimed.at(-1);
    const attention = {
      kind:
        result.agentMetadata?.accessBlockerReason === "auth_required"
          ? "sign_in"
          : "challenge",
      title:
        result.agentMetadata?.accessBlockerReason === "auth_required"
          ? `Sign in to continue: ${siteLabel}`
          : `This page needs you: ${siteLabel}`,
      detail:
        result.warning ??
        "Finish the step in this browser tab; Job Finder carries on with this source by itself.",
    } as const;
    if (tab) browser.parkTab(tab.id, attention);
    else browser.requestAttention(attention, null);
    return {
      ...result,
      agentMetadata: result.agentMetadata
        ? {
            ...result.agentMetadata,
            parkedTab: {
              ...parked,
              tabId: tab?.id ?? null,
              title: tab?.title ?? null,
            },
          }
        : null,
    };
  };
  const showBoundPage = (key: string): boolean => {
    const tabs = browser.getApplicationTabIds(key);
    // A live sign-in popup belongs to the same binding. A detached
    // Playwright page must not cause Open to release the whole draft.
    return tabs.length > 1
      ? browser.focusRetainedApplicationPage(key)
      : tabs.length === 1 && browser.showTab(tabs[0]!);
  };
  const flagAfter = async <T>(source: JobSource, work: Promise<T>) => {
    const result = await work;
    await runtime.getSessionState(source).then(flagSession, () => undefined);
    return result;
  };
  return {
    ...runtime,
    ...(runtime.withTaskPage
      ? ({
          withTaskPage: (options, run) =>
            browser.runAutomation(
              options.label,
              options.signal,
              (signal, updateActivity, claimPage, claimedTabs) =>
                runtime.withTaskPage!(
                  {
                    ...options,
                    signal,
                    host: {
                      ...pageHost(claimPage, claimedTabs, options.onTab),
                      onWaitingForBrowserTab: () =>
                        updateActivity(
                          "Browser tab limit reached · Waiting for a free tab",
                        ),
                      parkPage: async (page) => {
                        // A popup or an auxiliary tab may be the last claim.
                        // Ask the bridge for this Page's exact native identity.
                        const tabId =
                          await browser.identifyAutomationPage(page);
                        if (!tabId || !(await claimedTabs()).includes(tabId))
                          return null;
                        signal.throwIfAborted();
                        if (page.isClosed()) return null;
                        browser.parkTab(tabId, {
                          kind: "user_action",
                          title: options.label,
                          detail: "Review or continue in this tab.",
                        });
                        return tabId;
                      },
                    },
                  },
                  run,
                ),
              { cleanupOnFinish: true },
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(runtime.readRenderedPage
      ? {
          readRenderedPage: (url, options) =>
            browser.runAutomation(
              "Reading job listing",
              undefined,
              (signal, _update, claimPage, claimedTabs) =>
                runtime.readRenderedPage!(url, {
                  ...options,
                  signal: options?.signal
                    ? AbortSignal.any([signal, options.signal])
                    : signal,
                  onPage: async (page) => {
                    claimPage(page);
                    await claimedTabs();
                    await options?.onPage?.(page);
                  },
                }),
              // The reader closes the main page. Its popups belong to the
              // same operation, including when navigation throws.
              { cleanupOnFinish: true },
            ),
        }
      : {}),
    async getSessionState(source) {
      const session = await runtime.getSessionState(source);
      const state = browser.getState();
      return state.phase === "closed" || state.phase === "closing"
        ? {
            ...session,
            status: "unknown",
            label: "Browser closed",
            detail:
              "Open the browser to visit a website. Saved sign-ins are kept.",
          }
        : session.status === "unknown"
          ? {
              ...session,
              status: "ready",
              label: "Browser open",
              detail:
                "The browser is available. A website may still require sign-in.",
            }
          : session;
    },
    async openSession(source, options?: OpenBrowserSessionOptions) {
      if (options?.purpose === "automation") {
        return browser.runAutomation("Opening browser", undefined, () =>
          runtime.openSession(source, options).then(flagSession),
        );
      }
      // Opening the shared browser is observation or task-local help, not a
      // request to stop every other discovery or preparation. A tab parked
      // for this step is shown as it is; its address may have moved on since
      // it was parked, and opening that address again would make a second tab.
      const shown = options?.tabId ? browser.showTab(options.tabId) : false;
      if (!shown && options?.parkedFor && options.targetUrl)
        // The parked tab is gone (a restart, or it was closed): open the
        // address again as that parked tab, bound to the same request.
        browser.reopenParkedTab(
          options.targetUrl,
          options.tabId ?? null,
          options.parkedFor === "sign_in"
            ? {
                kind: "sign_in",
                title: "Sign in to continue",
                detail:
                  "Sign in here; Job Finder carries on with this source by itself once you're in.",
              }
            : {
                kind: "challenge",
                title: "This page needs a human",
                detail:
                  "Finish the step in this tab; Job Finder carries on with this source by itself.",
              },
        );
      else if (!shown)
        await browser.command({
          type: "open",
          ...(options?.targetUrl ? { url: options.targetUrl } : {}),
        });
      // Human sign-in remains usable while agent activity is paused.
      return {
        ...(await runtime.getSessionState(source)),
        status: "ready",
        label: "Browser open",
        detail: "Sign in in the browser, then return to your workflow.",
      };
    },
    closeSession: (source) => runtime.closeSession(source),
    onApplicationSendPressed: (listener) =>
      browser.onApplicationSendPressed(listener),
    async readApplicationPageWithPerson(source, key, options) {
      // Native input records the press independently of the document,
      // including when navigation has already replaced the original form.
      if (
        options?.onlyIfSendPressed &&
        browser.applicationPageWithPerson(key) &&
        !browser.ownerHasSendEvidence(key)
      )
        return null;
      const page = await browser.readApplicationPageWithPerson(key);
      if (!page)
        return (
          (await runtime.readApplicationPageWithPerson?.(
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
      const heard = await runtime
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
      nativeFormSyncDirty.delete(key);
      try {
        await runtime.releaseApplicationPageBinding?.(source, key);
      } finally {
        applicationSources.delete(key);
        applicationReclaimChecks.delete(key);
        browser.releaseOwnedTabs(key, { finished: true });
      }
    },
    ...(runtime.transferApplicationPageBinding
      ? {
          async transferApplicationPageBinding(
            source: JobSource,
            previousKey: string,
            nextKey: string,
          ) {
            if (browser.ownerHasSendEvidence(previousKey)) return false;
            const restore = await browser.reclaimOwnedTabs(previousKey);
            try {
              if (browser.ownerHasSendEvidence(previousKey)) {
                restore();
                return false;
              }
              const transferred = await runtime.transferApplicationPageBinding!(
                source,
                previousKey,
                nextKey,
              );
              if (!transferred) {
                restore();
                return false;
              }
              if (browser.ownerHasSendEvidence(previousKey)) {
                await runtime.renameApplicationPageBinding?.(
                  source,
                  nextKey,
                  previousKey,
                );
                restore();
                return false;
              }
              browser.transferOwnedTabs(previousKey, nextKey);
              browser.completeOwnedTabReclaim(nextKey);
              applicationSources.delete(previousKey);
              applicationSources.set(nextKey, source);
              const priorCheck = applicationReclaimChecks.get(previousKey);
              applicationReclaimChecks.delete(previousKey);
              if (priorCheck) applicationReclaimChecks.set(nextKey, priorCheck);
              return true;
            } catch (error) {
              restore();
              throw error;
            }
          },
        }
      : {}),
    ...(runtime.renameApplicationPageBinding
      ? {
          async adoptApplicationPageOwnership(
            source: JobSource,
            previousKey: string,
            nextKey: string,
          ) {
            if (
              !browser.getApplicationTabIds(previousKey).length ||
              browser.ownerHasSendEvidence(previousKey)
            )
              return false;
            await runtime.renameApplicationPageBinding!(
              source,
              previousKey,
              nextKey,
            );
            // No await between this recheck and the native ownership move.
            if (
              browser.ownerHasSendEvidence(previousKey) ||
              !browser.getApplicationTabIds(previousKey).length
            ) {
              await runtime.renameApplicationPageBinding!(
                source,
                nextKey,
                previousKey,
              );
              return false;
            }
            browser.transferOwnedTabs(previousKey, nextKey);
            nativeFormSyncDirty.delete(previousKey);
            applicationSources.delete(previousKey);
            applicationSources.set(nextKey, source);
            const priorCheck = applicationReclaimChecks.get(previousKey);
            applicationReclaimChecks.delete(previousKey);
            if (priorCheck) applicationReclaimChecks.set(nextKey, priorCheck);
            return true;
          },
        }
      : {}),
    async closeParkedTab(source, tab) {
      if (tab.tabId) {
        browser.closeParkedTab(tab.tabId);
        return;
      }
      await runtime.closeParkedTab?.(source, tab);
    },
    runDiscovery: (source, preferences) =>
      browser.runAutomation("Finding jobs", undefined, () =>
        flagAfter(source, runtime.runDiscovery(source, preferences)),
      ),
    executeEasyApply: (source, input) =>
      browser.runAutomation("Preparing application", undefined, () =>
        runtime.executeEasyApply(source, input).then(flagResult),
      ),
    async inspectSourceAccess(source, input) {
      // A parked tab is read in place, and only that tab: another tab on the
      // same site never stands in for it. Without a live parked tab (none
      // was recorded, or a restart closed it), the one tab open on the
      // expected site is read, and only when exactly one is: the person may
      // have signed in in a tab they opened themselves, which automation
      // cannot see.
      const probeTabId = resolveSourceAccessProbeTab(
        browser.getState().tabs,
        input,
      );
      if (probeTabId) {
        const read = await browser
          .readTab<VisibleAccessSignals>(
            probeTabId,
            VISIBLE_ACCESS_SIGNALS_SCRIPT,
          )
          .catch(() => null);
        if (!read)
          return {
            state: "inconclusive" as const,
            checkedAt: new Date().toISOString(),
            currentOrigin: null,
            signals: [],
          };
        return classifySourceAccess({
          currentUrl: read.url,
          input,
          readSignals: () => Promise.resolve(read.value),
        });
      }
      return runtime.inspectSourceAccess
        ? runtime.inspectSourceAccess(source, input)
        : {
            state: "inconclusive" as const,
            checkedAt: new Date().toISOString(),
            currentOrigin: null,
            signals: [],
          };
    },
    executeApplicationFlow: (source, input, options) =>
      browser.runAutomation(
        input.activityLabel ?? "Preparing application",
        options?.signal,
        (signal, updateActivity, claimPage, claimedTabs) => {
          let retainedFailure = false;
          return runtime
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
                        prepareOwnedCredentials(claimedTabs, url),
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
                          ? generateOwnedAccount(claimedTabs, {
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
                        resolveOwnedAccount(claimedTabs, input),
                      listAccountDrafts: async () => {
                        const raw = await formInput.session.readPage();
                        const tab = await ownedTab(claimedTabs, raw.url ?? "");
                        return tab
                          ? browser.listAccountDrafts(tab.id)
                          : missingTab;
                      },
                      fillAccountDraft: async (ref, credentialId) => {
                        const raw = await formInput.session.readPage();
                        const control = raw.controls.find(
                          (c) => (c.ref ?? `c${c.index}`) === ref,
                        );
                        const tab = await ownedTab(claimedTabs, raw.url ?? "");
                        return control && tab
                          ? browser.fillAccountDraft(tab.id, credentialId, {
                              controlIndex: control.index,
                              id: control.id,
                              name: control.name,
                              ...(control.frame
                                ? { frame: control.frame }
                                : {}),
                            })
                          : false;
                      },
                      listSavedCredentials: async () => {
                        const raw = await formInput.session.readPage();
                        const tab = await ownedTab(claimedTabs, raw.url ?? "");
                        return tab
                          ? browser.listAgentCredentials(tab.id)
                          : missingTab;
                      },
                      fillSavedCredential: async (ref, credentialId) => {
                        const raw = await formInput.session.readPage();
                        const control = raw.controls.find(
                          (c) => (c.ref ?? `c${c.index}`) === ref,
                        );
                        if (!control) return false;
                        const tab = await ownedTab(claimedTabs, raw.url ?? "");
                        return tab
                          ? browser.fillAgentCredential(tab.id, credentialId, {
                              controlIndex: control.index,
                              id: control.id,
                              name: control.name,
                              ...(control.frame
                                ? { frame: control.frame }
                                : {}),
                            })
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
                (await runtime
                  .hasApplicationPageBinding?.(source, key)
                  .catch(() => false)) === true;
              for (const tabId of tabs)
                browser.setApplicationTabLabel(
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
                browser.markFinishedTabs(tabs);
              // Every page left waiting on the person counts toward the
              // live limit: Ready forms and pages stopped at Needs you.
              // Register source + reclaim eligibility before marking prepared
              // so an immediate reclaim pass never observes missing metadata.
              if (
                input.applicationPageBindingKey &&
                (!WAITING_PAGE_ENDS.has(result.state) || keptFailure)
              ) {
                const key = input.applicationPageBindingKey;
                applicationSources.set(key, source);
                applicationReclaimChecks.set(
                  key,
                  waitingPageReclaimCheck(input, result),
                );
                // Keep the newest paused forms within the person's waiting
                // tab limit. Mixed forms depend on their original tab, and
                // native forms need a spare tab to verify an exact refill.
                const marked =
                  isQuestionOnlyWait(result) &&
                  !runtime.hasSavedApplicationForm?.(source, key)
                    ? browser.markPreparedForm(key, { questionOnly: true })
                    : browser.markPreparedForm(key);
                if (!marked) {
                  applicationSources.delete(key);
                  applicationReclaimChecks.delete(key);
                }
              }
              const attentionTabId =
                (key ? browser.retainedApplicationTab?.(key) : undefined) ??
                tabs.at(-1) ??
                null;
              return flagResult(result, attentionTabId, input.job.company);
            });
        },
        { owner: input.applicationPageBindingKey ?? null },
      ),
    ...(runtime.runAgentDiscovery
      ? ({
          runAgentDiscovery: (source, options) =>
            browser.runAutomation(
              `Browsing ${options.siteLabel}`.slice(0, 200),
              options.signal,
              (signal, _updateActivity, claimPage, claimedTabs) => {
                const currentTabs = browser.getState().tabs;
                const protectedPages = (options.protectedPages ?? []).map(
                  (protectedPage) => {
                    const currentTab = protectedPage.tabId
                      ? currentTabs.find(
                          (candidate) => candidate.id === protectedPage.tabId,
                        )
                      : null;
                    return currentTab
                      ? {
                          ...protectedPage,
                          url: currentTab.url,
                          title: currentTab.title,
                        }
                      : protectedPage;
                  },
                );
                return runtime.runAgentDiscovery!(source, {
                  ...options,
                  ...pageHost(claimPage, claimedTabs),
                  protectedPages,
                  signal,
                  onWaitingForBrowserTab: () => {
                    _updateActivity(
                      "Browser tab limit reached · Waiting for a free tab",
                    );
                    options.onWaitingForBrowserTab?.();
                  },
                }).then(async (result) =>
                  attachParkedTab(
                    result,
                    result.agentMetadata?.parkedTab ? await claimedTabs() : [],
                    options.siteLabel ?? result.querySummary,
                  ),
                );
              },
              {
                cleanupOnFinish: true,
                ...(options.searchRequest?.sourceIds?.length === 1 &&
                options.dedicatedPage
                  ? {
                      discoverySite: {
                        id: Number(options.searchRequest.sourceIds[0]),
                        label: options.siteLabel,
                      },
                    }
                  : {}),
              },
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(runtime.observeApplicationForm
      ? ({
          observeApplicationForm: (source, options) =>
            browser.runAutomation("Reading application", undefined, () =>
              runtime.observeApplicationForm!(source, options),
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(runtime.getApplicationPageState
      ? {
          getApplicationPageState: (source: JobSource, key: string) =>
            browser.getApplicationTabIds(key).length > 0
              ? Promise.resolve({
                  resultId: key,
                  state: "open" as const,
                  reason: null,
                })
              : runtime.getApplicationPageState!(source, key),
        }
      : {}),
    ...(runtime.handApplicationPageToPerson
      ? ({
          async handApplicationPageToPerson(source, key) {
            const finishNativeHandoff = async (): Promise<boolean> => {
              if (!browser.isApplicationPageHeldByPerson?.(key)) return false;
              const opened =
                (await browser.ensureApplicationPageOpenForPerson?.(key)) ??
                browser.getApplicationTabIds(key).length > 0;
              if (!opened) return false;
              applicationSources.set(key, source);
              runtime.noteApplicationPageWithPerson?.(source, key);
              await syncNativePreparedForm(source, key);
              return true;
            };
            if (await finishNativeHandoff()) return;
            try {
              const result = await runtime.handApplicationPageToPerson!(
                source,
                key,
              );
              if (!result || result.ok) applicationSources.set(key, source);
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
    ...(runtime.reopenApplicationPage
      ? ({
          async reopenApplicationPage(source, key, onProgress) {
            if (showBoundPage(key)) {
              applicationSources.set(key, source);
              onProgress?.({ resultId: key, phase: "ready" });
              return { resultId: key, state: "open", reason: null };
            }
            let readyEmitted = false;
            const state = await runtime.reopenApplicationPage!(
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
              if (showBoundPage(key)) {
                applicationSources.set(key, source);
                if (readyEmitted)
                  onProgress?.({ resultId: key, phase: "ready" });
                return state;
              }
              runtime.forgetClosedApplicationPage?.(source, key);
              browser.releaseOwnedTabs?.(key);
              applicationSources.delete(key);
              applicationReclaimChecks.delete(key);
              const fallback = await runtime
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
    ...(runtime.hasApplicationPageBinding
      ? ({
          hasApplicationPageBinding: (source, pageBindingKey) =>
            // A person-held native tab stays live when its automation Page
            // detaches. A CDP-only check otherwise retires the application
            // before its own submit can be observed.
            browser.getApplicationTabIds(pageBindingKey).length > 0
              ? Promise.resolve(true)
              : runtime.hasApplicationPageBinding!(source, pageBindingKey),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(runtime.focusApplicationPageBinding
      ? {
          async focusApplicationPageBinding(source: JobSource, key: string) {
            if (showBoundPage(key)) {
              applicationSources.set(key, source);
              return true;
            }
            const focused = await runtime.focusApplicationPageBinding!(
              source,
              key,
            );
            if (!focused) {
              browser.releaseOwnedTabs(key);
              applicationSources.delete(key);
              applicationReclaimChecks.delete(key);
            } else {
              applicationSources.set(key, source);
            }
            // Reopening can create/adopt a native tab during the await.
            // Show only that exact binding, never the host's current tab.
            return focused && showBoundPage(key);
          },
        }
      : {}),
    ...(runtime.executeExactlyOneFinalAction
      ? ({
          executeExactlyOneFinalAction: (source, input) =>
            browser.runAutomation(
              "Reviewing authorized action",
              input.signal,
              (signal) => {
                if (
                  input.pageBindingKey &&
                  browser.isApplicationPageLent(input.pageBindingKey)
                )
                  throw new Error(
                    "The assistant is editing this application. Wait for the turn to finish before sending.",
                  );
                return runtime.executeExactlyOneFinalAction!(source, {
                  ...input,
                  signal,
                });
              },
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
    ...(runtime.captureVisualSnapshot
      ? ({
          captureVisualSnapshot: (source, request) =>
            browser.runAutomation("Reading browser page", undefined, () =>
              runtime.captureVisualSnapshot!(source, request),
            ),
        } satisfies Partial<BrowserSessionRuntime>)
      : {}),
  };
}
