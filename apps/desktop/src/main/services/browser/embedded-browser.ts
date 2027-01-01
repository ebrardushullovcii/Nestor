import type { BrowserWindow, Session } from "electron";
import type { Browser, Page } from "playwright";
import type {
  DesktopBrowserState,
  DesktopBrowserAttention,
  DesktopBrowserCommand,
  DesktopBrowserSnapshot,
  RawApplyPage,
  BrowserPasswordFieldTarget,
  DesktopBrowserViewport,
  WaitingFormMemory,
} from "@nestor/contracts";
import type { BrowserPasswords } from "./passwords/browser-passwords";
import type { SiteIconCache } from "./embedded/site-icon-cache";
import {
  IDLE_AUTOMATION_CLOSE_MS,
  IdleAutomationTeardown,
} from "./embedded/automation/idle-automation-teardown";
import {
  type ActivityHooks,
  BrowserState,
} from "./embedded/embedded-browser-state";
import { onStateChanged, getState } from "./embedded/window/published-state";
import {
  isApplicationPageHeldByPerson,
  ownerHasSendEvidence,
  getApplicationTabIds,
  isApplicationTab,
} from "./embedded/tab-management/tab-facts";
import {
  openTabCount,
  workingTabCount,
} from "./embedded/tab-management/tab-counts";
import {
  setApplicationHandoff,
  requestAttention,
} from "./embedded/window/attention";
import { setApplicationTabLabel } from "./embedded/tab-management/tab-labels";
import {
  passwords,
  clearSavedPasswords,
  prepareAgentCredentials,
  listAgentCredentials,
  listAccountDrafts,
  fillAccountDraft,
  fillAgentCredential,
  generateAccountCredential,
  resolveAccountCredential,
} from "./embedded/password-access";
import { getSession, watchSiteIcons } from "./embedded/session";
import { readTab } from "./embedded/tab-management/read-tab";
import {
  setPreparedFormReclaimer,
  setPreparedFormPersister,
  setApplicationTabsClosedHandler,
  captureNativePreparedForm,
} from "./embedded/application-forms/prepared-form-saves";
import {
  ownsRenderer,
  captureActivePage,
} from "./embedded/window/page-placement";
import { markFinishedTabs } from "./embedded/page-lifecycle/close-page";
import { setViewport } from "./embedded/window/presentation";
import {
  onApplicationSendPressed,
  noteSourceAccess,
  noteSent,
} from "./embedded/application-forms/send-notices";
import { reduceWaitingFormMemory } from "./embedded/application-forms/waiting-memory";
import { getWaitingFormMemory } from "./embedded/waiting-memory/read-memory";
import {
  setLiveWaitingPageLimit,
  markPreparedForm,
  hasAutomationTabCapacity,
} from "./embedded/tab-management/live-waiting-limit";
import {
  lendTab,
  endLoan,
  isApplicationPageLent,
  isTabLent,
  revokeLoan,
} from "./embedded/tab-management/lent-tabs";
import {
  setActivityHooks,
  syncActivityPaused,
  isClosedByPerson,
  clearPersonPause,
} from "./embedded/automation/pausing";
import {
  attachWindow,
  canIdleCloseAutomationSession,
  releaseAutomationSession,
  close,
} from "./embedded/page-lifecycle/closing";
import { command } from "./embedded/embedded-browser-commands";
import { getOpenBrowser, connect, waitUntilReady } from "./embedded/connection";
import {
  ensureApplicationPageOpenForPerson,
  reclaimOwnedTabs,
  completeOwnedTabReclaim,
  transferOwnedTabs,
  releaseOwnedTabs,
} from "./embedded/tab-management/tab-ownership";
import {
  showTab,
  parkTab,
  reopenParkedTab,
  isTabParked,
  sourceHandoffTab,
  claimApplicationHandoff,
  closeParkedTab,
} from "./embedded/tab-management/parked-tabs";
import {
  readApplicationPageWithPerson,
  applicationPageWithPerson,
  retainedApplicationTab,
  focusRetainedApplicationPage,
} from "./embedded/application-forms/application-pages";
import {
  identifyAutomationPage,
  capturePageForTrace,
  ownedApplicationPage,
} from "./embedded/automation/automation-pages";
import {
  type AutomationRunOptions,
  type ClaimAutomationPage,
  type ClaimedAutomationTabs,
  runAutomation,
} from "./embedded/automation/run-automation";

export { IDLE_AUTOMATION_CLOSE_MS };

export interface EmbeddedBrowserOptions {
  /** Override idle automation teardown delay (defaults to IDLE_AUTOMATION_CLOSE_MS). */
  idleAutomationCloseMs?: number;
}

export class EmbeddedBrowser {
  private readonly state: BrowserState;

  constructor(options: EmbeddedBrowserOptions = {}) {
    const delay = options.idleAutomationCloseMs;
    const delayMs =
      delay !== undefined && Number.isFinite(delay) && delay >= 0
        ? delay
        : IDLE_AUTOMATION_CLOSE_MS;
    this.state = new BrowserState(
      (state) =>
        new IdleAutomationTeardown({
          delayMs,
          canClose: () => canIdleCloseAutomationSession(state),
          onIdleClose: () => {
            void releaseAutomationSession(state).catch(() => undefined);
          },
        }),
    );
  }
  passwords(): BrowserPasswords {
    return passwords(this.state);
  }

  clearSavedPasswords(): void {
    return clearSavedPasswords(this.state);
  }

  prepareAgentCredentials(tabId: string): Promise<boolean> {
    return prepareAgentCredentials(this.state, tabId);
  }

  listAgentCredentials(tabId: string) {
    return listAgentCredentials(this.state, tabId);
  }

  listAccountDrafts(tabId: string) {
    return listAccountDrafts(this.state, tabId);
  }

  fillAccountDraft(
    tabId: string,
    credentialId: string,
    target: BrowserPasswordFieldTarget,
  ) {
    return fillAccountDraft(this.state, tabId, credentialId, target);
  }

  fillAgentCredential(
    tabId: string,
    credentialId: string,
    target: BrowserPasswordFieldTarget,
  ): Promise<boolean> {
    return fillAgentCredential(this.state, tabId, credentialId, target);
  }

  generateAccountCredential(
    tabId: string,
    username: string,
    targets: BrowserPasswordFieldTarget[],
  ) {
    return generateAccountCredential(this.state, tabId, username, targets);
  }

  resolveAccountCredential(
    tabId: string,
    input: Parameters<BrowserPasswords["resolveAccountCredential"]>[1],
  ) {
    return resolveAccountCredential(this.state, tabId, input);
  }

  onApplicationSendPressed(
    listener: (press: {
      resultId: string;
      pressedAt: string;
      pageUrl: string;
    }) => void,
  ): () => void {
    return onApplicationSendPressed(this.state, listener);
  }

  noteSourceAccess(site: string): void {
    return noteSourceAccess(this.state, site);
  }

  noteSent(
    owner: string,
    sent: Omit<NonNullable<DesktopBrowserState["sentNotice"]>, "id">,
  ): void {
    return noteSent(this.state, owner, sent);
  }

  setApplicationTabLabel(
    tabId: string,
    title: string,
    company: string,
    location = "",
    reference = tabId.slice(-6),
    restoredLabel?: string,
  ): void {
    return setApplicationTabLabel(
      this.state,
      tabId,
      title,
      company,
      location,
      reference,
      restoredLabel,
    );
  }

  attachWindow(window: BrowserWindow): void {
    return attachWindow(this.state, window);
  }

  ownsRenderer(id: number): boolean {
    return ownsRenderer(this.state, id);
  }

  setActivityHooks(hooks: ActivityHooks): void {
    return setActivityHooks(this.state, hooks);
  }

  syncActivityPaused(paused: boolean): void {
    return syncActivityPaused(this.state, paused);
  }

  isClosedByPerson(): boolean {
    return isClosedByPerson(this.state);
  }

  clearPersonPause(): void {
    return clearPersonPause(this.state);
  }

  setApplicationHandoff(
    tabId: string,
    attention: DesktopBrowserAttention | null,
  ): void {
    return setApplicationHandoff(this.state, tabId, attention);
  }

  setLiveWaitingPageLimit(limit: number): void {
    return setLiveWaitingPageLimit(this.state, limit);
  }

  setApplicationTabsClosedHandler(
    handler: (owner: string | null) => void,
  ): void {
    return setApplicationTabsClosedHandler(this.state, handler);
  }

  setPreparedFormReclaimer(
    reclaim: (owner: string, canDiscard: () => boolean) => Promise<boolean>,
  ): void {
    return setPreparedFormReclaimer(this.state, reclaim);
  }

  setPreparedFormPersister(persist: (owner: string) => Promise<void>): void {
    return setPreparedFormPersister(this.state, persist);
  }

  isApplicationPageHeldByPerson(owner: string): boolean {
    return isApplicationPageHeldByPerson(this.state, owner);
  }

  ensureApplicationPageOpenForPerson(owner: string): Promise<boolean> {
    return ensureApplicationPageOpenForPerson(this.state, owner);
  }

  captureNativePreparedForm<T>(
    owner: string,
    script: string,
  ): Promise<
    | { status: "captured"; value: T }
    | { status: "unsupported" }
    | { status: "unavailable" }
  > {
    return captureNativePreparedForm(this.state, owner, script);
  }

  markPreparedForm(
    owner: string,
    options: { questionOnly?: boolean } = {},
  ): boolean {
    return markPreparedForm(this.state, owner, options);
  }

  reclaimOwnedTabs(owner: string): Promise<() => void> {
    return reclaimOwnedTabs(this.state, owner);
  }

  ownerHasSendEvidence(owner: string): boolean {
    return ownerHasSendEvidence(this.state, owner);
  }

  completeOwnedTabReclaim(owner: string): void {
    return completeOwnedTabReclaim(this.state, owner);
  }

  transferOwnedTabs(previousKey: string, nextKey: string): void {
    return transferOwnedTabs(this.state, previousKey, nextKey);
  }

  releaseOwnedTabs(owner: string, options: { finished?: boolean } = {}): void {
    return releaseOwnedTabs(this.state, owner, options);
  }

  markFinishedTabs(tabIds: readonly string[]): void {
    return markFinishedTabs(this.state, tabIds);
  }

  onStateChanged(listener: (state: DesktopBrowserState) => void): () => void {
    return onStateChanged(this.state, listener);
  }

  getState(): DesktopBrowserState {
    return getState(this.state);
  }

  watchSiteIcons(cache: SiteIconCache): void {
    return watchSiteIcons(this.state, cache);
  }

  getSession(): Session {
    return getSession(this.state);
  }

  requestAttention(
    attention: DesktopBrowserAttention,
    tabId?: string | null,
  ): void {
    return requestAttention(this.state, attention, tabId);
  }

  parkTab(tabId: string, attention: DesktopBrowserAttention): void {
    return parkTab(this.state, tabId, attention);
  }

  reopenParkedTab(
    url: string,
    tabId: string | null,
    attention: DesktopBrowserAttention,
  ): string {
    return reopenParkedTab(this.state, url, tabId, attention);
  }

  isTabParked(tabId: string): boolean {
    return isTabParked(this.state, tabId);
  }

  sourceHandoffTab(taskId: number): string | null {
    return sourceHandoffTab(this.state, taskId);
  }

  claimApplicationHandoff(
    tabId: string,
    taskId: number,
    owner: string,
  ): Promise<boolean> {
    return claimApplicationHandoff(this.state, tabId, taskId, owner);
  }

  showTab(tabId: string): boolean {
    return showTab(this.state, tabId);
  }

  readTab<T>(
    tabId: string,
    script: string,
    frameTreeNodeId?: number,
  ): Promise<{ url: string; value: T } | null> {
    return readTab(this.state, tabId, script, frameTreeNodeId);
  }

  readApplicationPageWithPerson(owner: string): Promise<RawApplyPage | null> {
    return readApplicationPageWithPerson(this.state, owner);
  }

  applicationPageWithPerson(owner: string): boolean {
    return applicationPageWithPerson(this.state, owner);
  }

  retainedApplicationTab(owner: string): string | undefined {
    return retainedApplicationTab(this.state, owner);
  }

  focusRetainedApplicationPage(owner: string): boolean {
    return focusRetainedApplicationPage(this.state, owner);
  }

  openTabCount(): number {
    return openTabCount(this.state);
  }

  workingTabCount(): number {
    return workingTabCount(this.state);
  }

  getWaitingFormMemory(): WaitingFormMemory {
    return getWaitingFormMemory(this.state);
  }

  reduceWaitingFormMemory(): Promise<WaitingFormMemory> {
    return reduceWaitingFormMemory(this.state);
  }

  hasAutomationTabCapacity(reservedTabs = 0): boolean {
    return hasAutomationTabCapacity(this.state, reservedTabs);
  }

  assertAutomationSafe(): void {
    // ADR 0079: normal site service workers do not prevent automation.
  }

  closeParkedTab(id: string): void {
    return closeParkedTab(this.state, id);
  }

  captureActivePage(): Promise<DesktopBrowserSnapshot> {
    return captureActivePage(this.state);
  }

  setViewport(viewport: DesktopBrowserViewport): void {
    return setViewport(this.state, viewport);
  }

  lendTab(tabId: string): Promise<void> {
    return lendTab(this.state, tabId);
  }

  endLoan(tabId: string): void {
    return endLoan(this.state, tabId);
  }

  getApplicationTabIds(owner: string): string[] {
    return getApplicationTabIds(this.state, owner);
  }

  isApplicationTab(tabId: string): boolean {
    return isApplicationTab(this.state, tabId);
  }

  isApplicationPageLent(owner: string): boolean {
    return isApplicationPageLent(this.state, owner);
  }

  isTabLent(tabId: string): boolean {
    return isTabLent(this.state, tabId);
  }

  revokeLoan(tabId: string, reason: string): void {
    return revokeLoan(this.state, tabId, reason);
  }

  identifyAutomationPage(page: {
    evaluate: (
      fn: (token: string) => string,
      token: string,
    ) => Promise<unknown>;
  }): Promise<string | null> {
    return identifyAutomationPage(this.state, page);
  }

  capturePageForTrace(
    automationPage: Page,
    input: {
      masks: { x: number; y: number; width: number; height: number }[];
      viewport: { width: number; height: number };
      clip?: { x: number; y: number; width: number; height: number };
    },
  ): Promise<Uint8Array> {
    return capturePageForTrace(this.state, automationPage, input);
  }

  ownedApplicationPage(owner: string): Promise<{ page: Page | null } | null> {
    return ownedApplicationPage(this.state, owner);
  }

  getOpenBrowser(): Promise<Browser | null> {
    return getOpenBrowser(this.state);
  }

  connect(): Promise<Browser> {
    return connect(this.state);
  }

  waitUntilReady(): Promise<void> {
    return waitUntilReady(this.state);
  }

  runAutomation<T>(
    label: string,
    signal: AbortSignal | undefined,
    work: (
      signal: AbortSignal,
      updateActivity: (label: string) => void,
      claimPage: ClaimAutomationPage,
      claimedTabs: ClaimedAutomationTabs,
    ) => Promise<T>,
    options: AutomationRunOptions = {},
  ): Promise<T> {
    return runAutomation(this.state, label, signal, work, options);
  }

  command(request: DesktopBrowserCommand): Promise<DesktopBrowserState> {
    return command(this.state, request);
  }

  releaseAutomationSession(): Promise<void> {
    return releaseAutomationSession(this.state);
  }

  close(reason: "idle" | "requested" | "window_closed"): Promise<void> {
    return close(this.state, reason);
  }
}

export let browser: EmbeddedBrowser | null = null;
export function getEmbeddedBrowser(): EmbeddedBrowser {
  return (browser ??= new EmbeddedBrowser());
}
