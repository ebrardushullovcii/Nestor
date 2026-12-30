import { isVerificationMailboxUrl, traceEvent } from "@nestor/core/run-trace";
import {
  createConnectionIdleTimeout,
  reportSelfLimitHit,
  forwardPageSelfLimitHit,
} from "@nestor/core";
import {
  APPLY_PAGE_SELECTORS,
  collectApplyDocumentSnapshot,
  installPageMessageRecorderInPage,
  PAGE_MESSAGE_CONSOLE_PREFIX,
  pageMessageReadsAsFailure,
} from "@nestor/browser-runtime/apply-page";
import {
  MAX_LIVE_WAITING_FORMS,
  WAITING_FORM_BUDGET_PER_PAGE,
  measureWaitingFormMemory,
  waitingFormsOverBudget,
} from "./waiting-form-memory";
import {
  AutomationPageStaggerQueue,
  type DeferredPagePhases,
} from "./automation-page-stagger";
import { randomUUID } from "node:crypto";
import {
  app,
  BaseWindow,
  dialog,
  ipcMain,
  screen,
  session,
  shell,
  WebContentsView,
  nativeImage,
  type BrowserWindow,
  type Session,
  type BrowserWindowConstructorOptions,
} from "electron";
import type { Browser, Page } from "playwright";
import {
  DesktopBrowserStateSchema,
  EMBEDDED_BROWSER_MAX_WORKING_TABS,
  EMBEDDED_BROWSER_MAX_TOTAL_TABS,
  resolveBrowserAddress,
  type DesktopBrowserState,
  type DesktopBrowserAttention,
  type DesktopBrowserCommand,
  type DesktopBrowserSnapshot,
  type RawApplyPage,
  type BrowserPasswordFieldTarget,
  type DesktopBrowserViewport,
  type WaitingFormMemory,
} from "@nestor/contracts";
import path from "node:path";
import { TabLifecycle } from "./tab-lifecycle";
import { routeMainWindowZoomShortcut } from "../../setup/window-zoom";
import { createAgentInputLedger } from "./agent-input-ledger";
import { BrowserCdpBridge, type BrowserCdpPage } from "./browser-cdp-bridge";
import { getEmbeddedBrowserFocusAction } from "./embedded-browser-focus-policy";
import {
  isUsableViewRect,
  resolvePanelPageBounds,
  type ViewRect,
} from "./embedded-browser-layout";
import { parseSendObserverNotice, sendObserverSource } from "./send-observer";
import { alignClientHintHeaders } from "./browser-identity";
import { BrowserPasswords } from "./browser-passwords";
import {
  getSiteIconCache,
  refreshSiteIcon,
  type SiteIconCache,
} from "./site-icon-cache";
import {
  browserDisplayUrl,
  browserUserAgent,
  isBrowserNavigationAllowed,
  isSameBrowserNavigation,
  normalizeBrowserNavigation,
} from "./browser-navigation";
import { snapshotIsPrivate } from "./browser-snapshot-privacy";
import {
  IDLE_AUTOMATION_CLOSE_MS,
  IdleAutomationTeardown,
} from "./idle-automation-teardown";

export { IDLE_AUTOMATION_CLOSE_MS };
export const EMBEDDED_BROWSER_PARTITION = "persist:nestor-browser";
const MAX_TABS = EMBEDDED_BROWSER_MAX_WORKING_TABS;
const MAX_TOTAL_TABS = EMBEDDED_BROWSER_MAX_TOTAL_TABS;
const MEMORY_CLEANUP_INTERVAL_MS = 10_000;
const MEMORY_SAMPLE_INTERVAL_MS = 1_000;
const MEMORY_CLEANUP_SLICE_MS = 5_000;
const MEMORY_CLEANUP_QUIET_MS = 250;
/** Short burst window to coalesce focus emulation across sequential input steps. */
const FOCUS_RELEASE_COALESCE_MS = 150;
/** Short retry for a freshly prepared form whose SQLite commit may still be in flight. */
const FRESH_PREPARED_WINDOW_MS = 5_000;
const DEFERRED_FRESH_RECLAIM_MS = 300;
/** Short-burst waiting headroom while active automation runs before reclaiming oldest forms. */
const ACTIVE_WAITING_EXCESS_HEADROOM = 2;
interface BrowserPage extends BrowserCdpPage {
  view: WebContentsView;
  createdAt: number;
  /** Which window currently holds the page's view; see `backstage`. */
  host: BaseWindow | null;
  lastBounds?: ViewRect;
  lastVisible?: boolean;
  borderRadiusApplied?: boolean;
}
interface ActivityHooks {
  pause(reason: string): Promise<void>;
  resume(): Promise<void>;
  /**
   * The person handed back tabs they had stepped into. `owners` are the
   * owner keys of the runs that stepping in stopped, so the host can carry
   * those on.
   */
  handback?(owners: string[]): Promise<void>;
}

/** Why a run stopped when the person stepped into its tab. */
export const STEPPED_IN_ABORT_MESSAGE =
  "Stopped because you stepped into the browser. Hand it back with Resume agent and Job Finder carries on, or press Try again.";

export interface AutomationRunOptions {
  /**
   * An opaque key for the work this run does (for an application, its
   * result id), reported back through `handback` if the person steps in.
   */
  owner?: string | null;
  /** Finished discovery pages can be closed by the person in one action. */
  cleanupOnFinish?: boolean;
  /** Identify a dedicated read of the site the person is signing in to. */
  discoverySite?: { id: number; label: string };
}

/** Reports the page a run works in, so a click there stops only that run. */
export type ClaimAutomationPage = (page: {
  evaluate: (fn: (token: string) => string, token: string) => Promise<unknown>;
}) => void;

/** The tabs a run has claimed so far, once every pending claim has landed. */
export type ClaimedAutomationTabs = () => Promise<string[]>;

/**
 * Opens a prepare-only guard a run left in a page. Runs in the page's own
 * world; a page without the guard is untouched.
 */
const OPEN_PREPARE_ONLY_GUARD_FOR_PERSON = `(() => {
  const state = window.__nestorPrepareOnlyMutationGuardV1;
  if (state) state.finalActionAllowed = true;
})();`;

export interface EmbeddedBrowserOptions {
  /** Override idle automation teardown delay (defaults to IDLE_AUTOMATION_CLOSE_MS). */
  idleAutomationCloseMs?: number;
}

export class EmbeddedBrowser {
  private readonly idleTeardown: IdleAutomationTeardown;

  constructor(options: EmbeddedBrowserOptions = {}) {
    const delay = options.idleAutomationCloseMs;
    const delayMs =
      delay !== undefined && Number.isFinite(delay) && delay >= 0
        ? delay
        : IDLE_AUTOMATION_CLOSE_MS;
    this.idleTeardown = new IdleAutomationTeardown({
      delayMs,
      canClose: () => this.canIdleCloseAutomationSession(),
      onIdleClose: () => {
        void this.releaseAutomationSession().catch(() => undefined);
      },
    });
  }

  private get idleAutomationCloseTimer(): ReturnType<typeof setTimeout> | null {
    return this.idleTeardown.activeTimer;
  }

  private passwordManager: BrowserPasswords | null = null;
  passwords(): BrowserPasswords {
    if (!this.passwordManager) {
      this.passwordManager = new BrowserPasswords({
        pages: () => [...this.pageMap.values()],
        changed: () => this.emit(),
        chooseAccount: (tabId) =>
          this.requestAttention(
            {
              kind: "sign_in",
              title: "Choose a saved login",
              detail:
                "More than one account is saved for this site. Open Saved passwords in the browser toolbar and choose Fill for the account you want.",
            },
            tabId,
          ),
      });
      this.passwordManager.attach(ipcMain);
    }
    return this.passwordManager;
  }
  /** Explicit browser/workspace reset also removes the encrypted saved accounts. */
  clearSavedPasswords(): void {
    this.passwords().clear();
  }
  /** Main-only: settings and exact form/origin binding are checked on each use. */
  prepareAgentCredentials(tabId: string): Promise<boolean> {
    return this.passwords().prepareAgentCredentials(tabId);
  }
  listAgentCredentials(tabId: string) {
    return this.passwords().list(tabId);
  }
  listAccountDrafts(tabId: string) {
    return this.passwords().listAccountDrafts(tabId);
  }
  fillAccountDraft(
    tabId: string,
    credentialId: string,
    target: BrowserPasswordFieldTarget,
  ) {
    return this.passwords().fillAccountDraft(tabId, credentialId, target);
  }
  fillAgentCredential(
    tabId: string,
    credentialId: string,
    target: BrowserPasswordFieldTarget,
  ): Promise<boolean> {
    return this.passwords().autofill(tabId, credentialId, true, target);
  }
  generateAccountCredential(
    tabId: string,
    username: string,
    targets: BrowserPasswordFieldTarget[],
  ) {
    return this.passwords().generateAccountCredential(tabId, username, targets);
  }
  resolveAccountCredential(
    tabId: string,
    input: Parameters<BrowserPasswords["resolveAccountCredential"]>[1],
  ) {
    return this.passwords().resolveAccountCredential(tabId, input);
  }
  private window: BrowserWindow | null = null;
  private backstage: BaseWindow | null = null;
  private browserSession: Session | null = null;
  private readonly pageMap = new Map<string, BrowserPage>();
  private readonly closingTabs = new Set<string>();
  private readonly tabLifecycle = new TabLifecycle();
  private readonly pageListeners = new Set<(page: BrowserCdpPage) => void>();
  private stateListeners = new Set<(state: DesktopBrowserState) => void>();
  private activeTabId: string | null = null;
  private unboundSendNotice: { id: string; tabId: string } | null = null;
  private sourceAccessNotice: { id: string; site: string } | null = null;
  private sentNotice: NonNullable<DesktopBrowserState["sentNotice"]> | null =
    null;
  /** The sent form's tabs; when the last one closes and none are left, the peek hides. */
  private readonly sentTabs = new Set<string>();
  private readonly personInputAt = new Map<string, number>();
  /**
   * When the person pressed a prepared form's send in their own window, by
   * tab. Kept here, not in the page, so the page moving on (a "finish your
   * application" step, a new document without the guard) cannot erase it.
   */
  private readonly personSendPressedAt = new Map<string, number>();
  private readonly applicationSendListeners = new Set<
    (press: { resultId: string; pressedAt: string; pageUrl: string }) => void
  >();

  onApplicationSendPressed(
    listener: (press: {
      resultId: string;
      pressedAt: string;
      pageUrl: string;
    }) => void,
  ): () => void {
    this.applicationSendListeners.add(listener);
    return () => {
      this.applicationSendListeners.delete(listener);
    };
  }
  private readonly personSendContext = new Map<
    string,
    {
      confirmationBefore: string[];
      frameTreeNodeId?: number;
      origin?: string;
    }
  >();

  /** A prompt to record an outcome, never evidence that the site received it. */
  /**
   * What a page said through its own alert, as a banner on the person's tab.
   * A run reads its own pages' messages and says what they mean itself.
   */
  private notePageMessage(tabId: string, recorded: string): void {
    if (
      !this.personInputTabs.has(tabId) &&
      !this.personTabs.has(tabId) &&
      !this.heldTabs.has(tabId)
    )
      return;
    let said: { kind?: unknown; text?: unknown };
    try {
      said = JSON.parse(recorded) as { kind?: unknown; text?: unknown };
    } catch {
      return;
    }
    const text = typeof said.text === "string" ? said.text.trim() : "";
    if (!text) return;
    let site = "This site";
    try {
      site = new URL(this.pageMap.get(tabId)?.contents.getURL() ?? "").hostname;
    } catch {
      /* An unreadable address keeps the plain wording. */
    }
    this.requestAttention(
      {
        kind: pageMessageReadsAsFailure(text) ? "error" : "user_action",
        title: `Message from ${site}`,
        detail:
          said.kind === "alert"
            ? text
            : `${text.replace(/[\s?]+$/u, "")}? Nestor answered no, so the page went on without it.`,
      },
      tabId,
    );
  }

  /** The person's own press of a prepared form's send, just after their input. */
  private noteBoundSend(
    tabId: string,
    context: {
      confirmationBefore: string[];
      frameTreeNodeId?: number;
      origin?: string;
    } = { confirmationBefore: [] },
  ): void {
    if (!this.personInputTabs.has(tabId)) return;
    if (Date.now() - (this.personInputAt.get(tabId) ?? 0) > 2_000) return;
    this.personSendPressedAt.set(tabId, Date.now());
    this.personSendContext.set(tabId, context);
    const pageUrl = this.pageMap.get(tabId)?.contents.getURL();
    if (pageUrl)
      for (const [resultId, tabs] of this.ownedTabs)
        if (tabs.has(tabId)) {
          void this.triggerPreparedFormSync(resultId);
          for (const listener of this.applicationSendListeners)
            listener({
              resultId,
              pressedAt: new Date(
                this.personSendPressedAt.get(tabId)!,
              ).toISOString(),
              pageUrl,
            });
        }
  }

  private noteUnboundSend(tabId: string): void {
    if (Date.now() - (this.personInputAt.get(tabId) ?? 0) > 2_000) return;
    if (this.applicationTabLabels.has(tabId)) return;
    this.personInputAt.delete(tabId);
    this.unboundSendNotice = { id: randomUUID(), tabId };
    this.emit();
  }

  noteSourceAccess(site: string): void {
    this.sourceAccessNotice = { id: randomUUID(), site };
    if (this.pageMap.size === 0) this.setPresentation("minimized");
    this.emit();
  }

  /**
   * The person's own Send went through. Called before the form's tabs close,
   * so closing the last of them can hide the peek instead of leaving an
   * empty browser behind.
   */
  noteSent(
    owner: string,
    sent: Omit<NonNullable<DesktopBrowserState["sentNotice"]>, "id">,
  ): void {
    this.sentTabs.clear();
    for (const id of this.ownedTabs.get(owner) ?? []) this.sentTabs.add(id);
    this.sentNotice = {
      id: randomUUID(),
      ...sent,
      company: sent.company.slice(0, 200),
      title: sent.title.slice(0, 300),
    };
    this.emit();
  }

  private applicationTabLabels = new Map<
    string,
    {
      title: string;
      url: string;
      baseLabel: string;
      location?: string;
      reference: string;
    }
  >();

  setApplicationTabLabel(
    tabId: string,
    title: string,
    company: string,
    location = "",
    reference = tabId.slice(-6),
    restoredLabel?: string,
  ): void {
    const page = this.pageMap.get(tabId);
    if (!page || page.contents.isDestroyed()) return;
    const baseLabel =
      // The company leads, then the role ("Pebble Fernwheel · Senior
      // Software Engineer"): that is how the person names an application.
      // The place, then a short reference, are added only when two tabs
      // would otherwise read the same.
      restoredLabel?.slice(0, 280) ??
      [company.slice(0, 80), title.slice(0, 120)]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 280);
    this.applicationTabLabels.set(tabId, {
      title: baseLabel,
      baseLabel,
      location: location.slice(0, 80),
      reference,
      url: page.contents.getURL(),
    });
    const matches = [...this.applicationTabLabels.values()].filter(
      (label) => label.baseLabel === baseLabel,
    );
    if (matches.length > 1)
      for (const [index, label] of matches.entries()) {
        const samePlace = matches.some(
          (other) =>
            other !== label &&
            (other.location ?? "") === (label.location ?? ""),
        );
        const repeated = matches.some(
          (other) => other !== label && other.reference === label.reference,
        );
        const place = label.location ? ` · ${label.location}` : "";
        label.title = samePlace
          ? `${baseLabel}${place} · ${label.reference}${repeated ? `-${index + 1}` : ""}`
          : `${baseLabel}${place}`;
      }
    this.emit();
  }

  private automationPlaceholderTabId: string | null = null;
  private presentation: DesktopBrowserState["presentation"] = "minimized";
  private closed = true;
  private closing = false;
  /** Mirror of Job Finder's own pause (Home's Pause). */
  private activityPaused = false;
  /**
   * The person closed the browser from its menu while work ran. Background
   * work does not reopen it; their next deliberate start or Resume does.
   */
  private closedByPerson = false;
  /** Tabs the person stepped into, with the owners of the runs that stopped. */
  private readonly heldTabs = new Map<string, string[]>();
  /**
   * Tabs parked for the person (a source sign-in or check), with the banner
   * each one shows (null once the person dismissed it by working there).
   * Parked tabs are hidden from automation, so no other run can reuse,
   * navigate or close them while the person works there.
   */
  private readonly parkedTabs = new Map<
    string,
    DesktopBrowserAttention | null
  >();
  /** Tabs the person opened themselves; automation never uses or closes them. */
  private readonly personTabs = new Set<string>();
  private readonly personInputTabs = new Set<string>();
  /**
   * Tabs the person lent the assistant by sending a message while looking at
   * them (ADR 0038). Only the assistant's lease works there; the person's own
   * click or key in the tab takes it back at once.
   */
  private readonly lentTabs = new Set<string>();
  private activityHooks: ActivityHooks | null = null;
  private viewport: DesktopBrowserViewport | null = null;
  /** The last on-screen page size, for tabs sized while it is minimized. */
  private lastUsableViewport: ViewRect = {
    x: 0,
    y: 0,
    width: 1100,
    height: 640,
  };
  private backstageUntilFocus = false;
  private readonly operations = new Map<AbortController, string>();
  private readonly automationCommands = new Map<string, number>();
  private readonly focusedAutomationCommands = new Map<string, number>();
  /** Pages whose focus emulation is currently held on (active command or short burst tail). */
  private readonly focusEmulationDesired = new Map<string, boolean>();
  /** Short debounce timers releasing focus emulation after a burst of sequential input commands. */
  private readonly focusReleaseTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly focusReleaseUntil = new Map<string, number>();
  /** Per-page in-flight focus-emulation transitions, serialized so pipelined input stays ordered. */
  private readonly focusEmulationSync = new Map<string, Promise<void>>();
  private readonly automationIdleTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly automationIdleUntil = new Map<string, number>();
  /** Pages already confirmed unfrozen; cleared before freezing or on destroy. */
  private readonly pageKnownActive = new Set<string>();
  private readonly pageLifecycleEpoch = new Map<string, number>();
  /** The agent's input, told apart from the person's by source. */
  private readonly agentPresses = createAgentInputLedger();
  private readonly operationClaims = new Map<
    AbortController,
    { id: string; owner: string | null; tabs: Set<string>; checkingSite?: string }
  >();
  private bridge: BrowserCdpBridge | null = null;
  private connection: Promise<Browser> | null = null;
  private attention: DesktopBrowserAttention | null = null;
  /** The tab that asked for help when no per-tab entry applies. */
  private attentionTabId: string | null = null;
  /** Per-tab attention notices (e.g. kept-open CAPTCHA/sign-in handoffs), independent of other tabs and background automation. */
  private readonly tabAttentions = new Map<string, DesktopBrowserAttention>();
  private revision = 0;
  private closePromise: Promise<void> | null = null;
  private connectionGeneration = 0;
  private handoverPromise: Promise<void> | null = null;
  private releasePending = false;
  /**
   * Event-loop breathing window between consecutive backstage automation
   * WebContentsView creations so concurrent Search/Apply startup spreads
   * Chromium renderer spawns, native view setup, and CDP attachment across
   * non-blocking frames instead of stalling the main thread in one burst.
   */
  private static readonly AUTOMATION_PAGE_CREATE_STAGGER_MS = 50;
  private readonly automationPageStagger = new AutomationPageStaggerQueue(
    EmbeddedBrowser.AUTOMATION_PAGE_CREATE_STAGGER_MS,
  );

  attachWindow(window: BrowserWindow): void {
    if (this.window === window) return;
    this.window = window;
    window.on("focus", () => this.layout());
    window.on("blur", () => this.layout());
    window.on("resize", () => this.layout());
    window.on("show", () => this.layout());
    window.on("restore", () => this.layout());
    window.on("closed", () => {
      if (this.window !== window) return;
      this.window = null;
      void this.close("window_closed");
    });
  }

  /**
   * Automation pages must not pull the app to the front. On macOS almost
   * anything Chromium does to a page inside the app window can activate the
   * app when that window is not focused: a navigation committing, a popup,
   * a full-page screenshot, emulated focus. Every one of them switched the
   * user out of whatever full-screen app they were in. A hidden
   * non-activating panel window is immune to all of them, so whenever the app
   * window is not focused the pages live there. Background tabs also live
   * there so the main window only hosts the displayed page.
   */
  private getBackstage({ width, height }: ViewRect): BaseWindow {
    if (!this.backstage || this.backstage.isDestroyed()) {
      this.backstage = new BaseWindow({
        show: false,
        ...(process.platform === "darwin"
          ? { type: "panel" }
          : { skipTaskbar: true }),
        focusable: false,
        width,
        height,
      });
    }
    const [currentWidth, currentHeight] = this.backstage.getContentSize();
    if (width !== currentWidth || height !== currentHeight)
      this.backstage.setContentSize(width, height);
    return this.backstage;
  }

  private placePage(
    page: BrowserPage,
    host: BaseWindow,
    bounds: ViewRect,
    visible: boolean,
  ): void {
    if (
      this.closingTabs.has(page.id) ||
      host.isDestroyed() ||
      page.contents.isDestroyed()
    ) {
      return;
    }
    const moving = page.host !== host;
    const boundsChanged =
      !page.lastBounds ||
      page.lastBounds.x !== bounds.x ||
      page.lastBounds.y !== bounds.y ||
      page.lastBounds.width !== bounds.width ||
      page.lastBounds.height !== bounds.height;
    const visibilityChanged = page.lastVisible !== visible;
    if (!moving && !boundsChanged && !visibilityChanged) return;
    if (moving || (!visible && visibilityChanged)) {
      try {
        page.view.setVisible(false);
      } catch {
        /* Native view may already be torn down. */
      }
      page.lastVisible = false;
    }
    if (moving && page.host) {
      const previousHost = page.host;
      page.host = null;
      if (!previousHost.isDestroyed()) {
        try {
          previousHost.contentView.removeChildView(page.view);
        } catch {
          /* Native view or host may already be torn down. */
        }
      }
    }
    if (
      this.closingTabs.has(page.id) ||
      host.isDestroyed() ||
      page.contents.isDestroyed()
    ) {
      return;
    }
    if (moving || boundsChanged) {
      try {
        page.view.setBounds(bounds);
        page.lastBounds = { ...bounds };
      } catch {
        page.host = null;
        page.lastVisible = false;
        return;
      }
    }
    if (moving) {
      try {
        host.contentView.addChildView(page.view);
        page.host = host;
      } catch {
        page.host = null;
        page.lastVisible = false;
        if (page.contents.isDestroyed()) {
          this.closingTabs.add(page.id);
        }
        return;
      }
    }
    if (visible && host === this.window && !page.borderRadiusApplied) {
      try {
        page.view.setBorderRadius?.(12);
        page.borderRadiusApplied = true;
      } catch {
        /* Ignore if native view was torn down mid-layout. */
      }
    }
    if (visible && page.lastVisible !== true) {
      try {
        page.view.setVisible(true);
        page.lastVisible = true;
      } catch {
        page.lastVisible = false;
      }
    }
  }

  private isBackstageOnlyState(): boolean {
    return (
      this.closed ||
      this.closing ||
      this.presentation === "minimized" ||
      !this.viewport?.visible
    );
  }

  /**
   * Place a single background/backstage page without walking unrelated tabs or
   * querying the main window when the drawer is minimized or the active visible
   * tab did not change.
   */
  private placeBackgroundPage(page: BrowserPage): void {
    const window = this.window;
    if (
      !window ||
      window.isDestroyed() ||
      this.closingTabs.has(page.id) ||
      page.contents.isDestroyed()
    )
      return;
    const useBackstage =
      process.platform === "darwin" || process.platform === "win32";
    const { width, height } = this.lastUsableViewport;
    const backgroundBounds = { x: 0, y: 0, width, height };
    const host = useBackstage ? this.getBackstage(backgroundBounds) : window;
    this.placePage(page, host, backgroundBounds, useBackstage);
    this.syncTabLifecycle(page);
  }

  ownsRenderer(id: number): boolean {
    return (
      !!this.window &&
      !this.window.isDestroyed() &&
      this.window.webContents.id === id
    );
  }

  setActivityHooks(hooks: ActivityHooks): void {
    this.activityHooks = hooks;
  }
  syncActivityPaused(paused: boolean): void {
    this.activityPaused = paused;
    if (paused) {
      this.clearIdleAutomationCloseTimer();
      this.abortOperations(
        "Stopped because you paused Job Finder. Resume activity when you are ready.",
      );
    } else {
      this.scheduleIdleAutomationClose();
    }
    this.emit();
  }

  /** True after the person deliberately closed the browser mid-run until a new explicit start. */
  isClosedByPerson(): boolean {
    return this.closedByPerson;
  }

  /**
   * A deliberate start (Search now, Apply, Check source) after the person
   * closed the browser mid-run: new work may open it again.
   */
  clearPersonPause(): void {
    if (!this.closedByPerson) return;
    this.closedByPerson = false;
    this.scheduleIdleAutomationClose();
    this.emit();
  }

  private automationRefused(): boolean {
    return this.activityPaused || this.closedByPerson || this.closing;
  }

  // A handoff belongs to a specific tab, even after its first click or an
  // OAuth redirect. It ends with its task, independently of transient notices.
  private readonly applicationHandoffs = new Map<
    string,
    DesktopBrowserAttention
  >();

  setApplicationHandoff(
    tabId: string,
    attention: DesktopBrowserAttention | null,
  ): void {
    if (attention && this.pageMap.has(tabId)) {
      this.clearIdleAutomationCloseTimer();
      this.applicationHandoffs.set(tabId, attention);
      this.tabAttentions.delete(tabId);
      if (this.attentionTabId === tabId) {
        this.attention = null;
        this.attentionTabId = null;
      }
    } else {
      this.applicationHandoffs.delete(tabId);
      this.tabAttentions.delete(tabId);
      this.scheduleIdleAutomationClose();
    }
    this.emit();
  }

  private visibleAttention(): DesktopBrowserAttention | null {
    if (this.activeTabId) {
      return (
        this.tabAttention(this.activeTabId) ??
        (this.attention && this.attentionTabId === null ? this.attention : null)
      );
    }
    return this.attention;
  }

  private tabAttention(id: string): DesktopBrowserAttention | null {
    const handoff = this.applicationHandoffs.get(id);
    if (handoff) return handoff;
    const tabNotice = this.tabAttentions.get(id);
    if (tabNotice) return tabNotice;
    if (this.attention && this.attentionTabId === id) return this.attention;
    return this.parkedTabs.get(id) ?? null;
  }

  private readonly finishedTabs = new Set<string>();
  private readonly ownedTabs = new Map<string, Set<string>>();
  private readonly releasedOwnedTabs = new Set<string>();
  private readonly preparedForms = new Map<string, number>();
  private readonly preparedFormMarkedAt = new Map<string, number>();
  // Forms paused only on Needs you answers or an eligibility choice. The
  // person acts in Needs you, not on the page, and the form refills on
  // resume, so these never hold a kept-open slot (EverAI #726 and Netguru
  // #728 stayed open for minutes beside active work). Opening one moves it
  // back under the kept-open count.
  private readonly questionOnlyForms = new Set<string>();
  private preparedFormOrder = 0;
  private liveWaitingLimit = MAX_LIVE_WAITING_FORMS;
  // A durable save or exact refill can still be in progress. Suppress
  // repeated work until the stored retry-after timestamp. Released
  // bindings take their deferral with them.
  private readonly deferredReclaims = new WeakMap<Set<string>, number>();
  // Tabs already reclaimed by the runtime while waiting for native destroy.
  private readonly reclaimedTabs = new WeakSet<Set<string>>();

  private activeWaitingHeadroom(): number {
    return Math.min(ACTIVE_WAITING_EXCESS_HEADROOM, this.liveWaitingLimit);
  }

  /** How many waiting pages stay live: the Speed setting's level or custom count. */
  setLiveWaitingPageLimit(limit: number): void {
    this.liveWaitingLimit = Math.max(0, Math.floor(limit));
    void this.reduceWaitingFormMemory().catch(() => undefined);
  }
  private applicationTabsClosed: ((owner: string | null) => void) | null = null;

  setApplicationTabsClosedHandler(
    handler: (owner: string | null) => void,
  ): void {
    this.applicationTabsClosed = handler;
  }
  private readonly discardedFormLabels = new Map<
    string,
    {
      title: string;
      url: string;
      baseLabel: string;
      location?: string;
      reference: string;
    }
  >();
  private reclaimPreparedForm:
    | ((owner: string, canDiscard: () => boolean) => Promise<boolean>)
    | null = null;
  private persistPreparedForm: ((owner: string) => Promise<void>) | null = null;
  private readonly preparedFormSyncTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly preparedFormSyncPromises = new Map<string, Promise<void>>();

  setPreparedFormReclaimer(
    reclaim: (owner: string, canDiscard: () => boolean) => Promise<boolean>,
  ): void {
    this.reclaimPreparedForm = reclaim;
  }

  setPreparedFormPersister(persist: (owner: string) => Promise<void>): void {
    this.persistPreparedForm = persist;
  }

  private isTabHeldByPerson(tabId: string): boolean {
    return (
      !this.lentTabs.has(tabId) &&
      (this.heldTabs.has(tabId) ||
        this.parkedTabs.has(tabId) ||
        this.personTabs.has(tabId) ||
        this.personInputTabs.has(tabId))
    );
  }

  isApplicationPageHeldByPerson(owner: string): boolean {
    const tabs = this.getApplicationTabIds(owner);
    return tabs.length > 0 && tabs.some((id) => this.isTabHeldByPerson(id));
  }

  async ensureApplicationPageOpenForPerson(owner: string): Promise<boolean> {
    const tabs = this.getApplicationTabIds(owner);
    if (!tabs.length || !tabs.some((id) => this.isTabHeldByPerson(id)))
      return false;
    await Promise.all(
      tabs.map(async (tabId) => {
        const page = this.pageMap.get(tabId);
        if (!page || page.contents.isDestroyed()) return;
        await Promise.all(
          page.contents.mainFrame.framesInSubtree.map((frame) =>
            frame
              .executeJavaScript(OPEN_PREPARE_ONLY_GUARD_FOR_PERSON, false)
              .catch(() => undefined),
          ),
        );
      }),
    );
    return this.getApplicationTabIds(owner).length > 0;
  }

  async captureNativePreparedForm<T>(
    owner: string,
    script: string,
  ): Promise<
    | { status: "captured"; value: T }
    | { status: "unsupported" }
    | { status: "unavailable" }
  > {
    if (this.ownerHasSendEvidence(owner)) return { status: "unavailable" };
    const tabs = this.getApplicationTabIds(owner);
    if (tabs.length !== 1) return { status: "unavailable" };
    const tabId = tabs[0]!;
    if (!this.isTabHeldByPerson(tabId)) return { status: "unavailable" };
    const page = this.pageMap.get(tabId);
    if (!page || page.contents.isDestroyed() || page.contents.isLoading())
      return { status: "unavailable" };
    if (page.contents.mainFrame.framesInSubtree.length !== 1)
      return { status: "unsupported" };
    const read = await this.readTab<T | null>(tabId, script).catch(() => null);
    if (!read) return { status: "unavailable" };
    if (
      this.ownerHasSendEvidence(owner) ||
      !this.ownedTabs.get(owner)?.has(tabId) ||
      !this.isTabHeldByPerson(tabId) ||
      page.contents.isDestroyed() ||
      page.contents.isLoading() ||
      page.contents.mainFrame.framesInSubtree.length !== 1
    )
      return { status: "unavailable" };
    if (read.value === null) return { status: "unsupported" };
    return { status: "captured", value: read.value };
  }

  private ownersForTab(tabId: string): string[] {
    return [...this.ownedTabs.entries()]
      .filter(([, tabs]) => tabs.has(tabId))
      .map(([owner]) => owner);
  }

  private clearPreparedFormSyncTimer(owner: string): void {
    const timer = this.preparedFormSyncTimers.get(owner);
    if (timer) clearTimeout(timer);
    this.preparedFormSyncTimers.delete(owner);
  }

  private triggerPreparedFormSync(owner: string): Promise<void> {
    this.clearPreparedFormSyncTimer(owner);
    const persist = this.persistPreparedForm;
    if (!persist) return Promise.resolve();
    const run = Promise.resolve()
      .then(() => persist(owner))
      .catch(() => undefined);
    this.preparedFormSyncPromises.set(owner, run);
    void run.finally(() => {
      if (this.preparedFormSyncPromises.get(owner) === run)
        this.preparedFormSyncPromises.delete(owner);
    });
    return run;
  }

  private schedulePreparedFormSyncForTab(tabId: string): void {
    if (!this.persistPreparedForm || this.closing) return;
    if (!this.isTabHeldByPerson(tabId)) return;
    for (const owner of this.ownersForTab(tabId)) {
      this.clearPreparedFormSyncTimer(owner);
      const timer = setTimeout(() => {
        this.preparedFormSyncTimers.delete(owner);
        if (this.closing) return;
        if (
          !this.isApplicationPageHeldByPerson(owner) &&
          !this.ownerHasSendEvidence(owner)
        )
          return;
        void this.triggerPreparedFormSync(owner);
      }, 300);
      timer.unref();
      this.preparedFormSyncTimers.set(owner, timer);
    }
  }

  private async flushPreparedFormsForTab(tabId: string): Promise<void> {
    if (!this.persistPreparedForm) return;
    const owners = this.ownersForTab(tabId).filter(
      (owner) =>
        this.isApplicationPageHeldByPerson(owner) ||
        this.ownerHasSendEvidence(owner),
    );
    if (!owners.length) return;
    await Promise.allSettled(
      owners.map((owner) => this.triggerPreparedFormSync(owner)),
    );
  }

  private async flushAllPersonHeldPreparedForms(): Promise<void> {
    for (const timer of this.preparedFormSyncTimers.values())
      clearTimeout(timer);
    this.preparedFormSyncTimers.clear();
    const owners = this.persistPreparedForm
      ? [...this.ownedTabs.keys()].filter(
          (owner) =>
            this.isApplicationPageHeldByPerson(owner) ||
            this.ownerHasSendEvidence(owner),
        )
      : [];
    const pending = [
      ...new Set([...owners, ...this.preparedFormSyncPromises.keys()]),
    ];
    if (!pending.length) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.allSettled(
          pending.map((owner) =>
            owners.includes(owner)
              ? this.triggerPreparedFormSync(owner)
              : (this.preparedFormSyncPromises.get(owner) ?? Promise.resolve()),
          ),
        ),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 3_000);
          timer.unref();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private nextPreparedFormOrder(): number {
    this.preparedFormOrder += 1;
    return this.preparedFormOrder;
  }

  private isReclaimDeferred(owner: string): boolean {
    const tabs = this.ownedTabs.get(owner);
    const retryAfter = tabs && this.deferredReclaims.get(tabs);
    return retryAfter !== undefined && Date.now() <= retryAfter;
  }

  markPreparedForm(
    owner: string,
    options: { questionOnly?: boolean } = {},
  ): boolean {
    const tabs = this.ownedTabs.get(owner);
    if (!tabs?.size) return false;
    this.clearIdleAutomationCloseTimer();
    this.preparedForms.set(owner, this.nextPreparedFormOrder());
    this.preparedFormMarkedAt.set(owner, Date.now());
    if (options.questionOnly) this.questionOnlyForms.add(owner);
    else this.questionOnlyForms.delete(owner);
    for (const id of tabs) {
      this.finishedTabs.delete(id);
      const page = this.pageMap.get(id);
      if (!page || page.contents.isDestroyed()) continue;
      for (const frame of page.contents.mainFrame.framesInSubtree)
        void frame
          .executeJavaScript(
            "window.__nestorNativePreparedApplication = true",
            false,
          )
          .catch(() => undefined);
    }
    const label = this.discardedFormLabels.get(owner);
    if (label) {
      for (const id of tabs) {
        const page = this.pageMap.get(id);
        if (page && !page.contents.isDestroyed())
          this.applicationTabLabels.set(id, {
            ...label,
            url: page.contents.getURL(),
          });
      }
      this.discardedFormLabels.delete(owner);
      this.emit();
    }
    this.deferredReclaims.delete(tabs);
    this.reclaimedTabs.delete(tabs);
    // One more live page than the limit closes the oldest that has settled.
    // While active automation runs, keep a small burst buffer so short waves
    // do not contend on exact refill checks, while capping longer batches so
    // excess waiting tabs never pile up into memory spikes. A question-only
    // form is past the limit as soon as it settles.
    const activeCap =
      this.operations.size === 0
        ? this.liveWaitingLimit
        : this.liveWaitingLimit + this.activeWaitingHeadroom();
    if (this.waitingFormsBeyond(activeCap).size > 0)
      void this.runReduceWaitingFormMemory(false, {
        deferExcessWhileActive: true,
      }).catch(() => undefined);
    return true;
  }

  private liveWaitingForms(): string[] {
    return [...this.preparedForms.keys()].filter((owner) => {
      const tabs = this.ownedTabs.get(owner);
      return Boolean(tabs?.size) && !this.reclaimedTabs.has(tabs!);
    });
  }

  /**
   * Live waiting forms past the kept-open count. The most recent `limit`
   * forms that still wait on the page stay; a page that could not close still
   * holds its slot, so it never makes a more recent one close. Question-only
   * forms never hold a slot.
   */
  private waitingFormsBeyond(limit: number): Set<string> {
    const live = this.liveWaitingForms().sort(
      (a, b) =>
        (this.preparedForms.get(b) ?? 0) - (this.preparedForms.get(a) ?? 0),
    );
    const kept = new Set(
      live
        .filter((owner) => !this.questionOnlyForms.has(owner))
        .slice(0, Math.max(0, limit)),
    );
    return new Set(live.filter((owner) => !kept.has(owner)));
  }

  private canDiscardPreparedForm(owner: string): boolean {
    const tabs = this.ownedTabs.get(owner);
    if (!tabs?.size) return false;
    const liveTabs = [...tabs].filter((id) => {
      const page = this.pageMap.get(id);
      return Boolean(page && !page.contents.isDestroyed());
    });
    return (
      // The runtime can restore one page. Leaving a popup behind would
      // make Open mistake that popup for the discarded application.
      liveTabs.length === 1 &&
      liveTabs.every(
        (id) =>
          !this.heldTabs.has(id) &&
          !this.parkedTabs.has(id) &&
          !this.personTabs.has(id) &&
          !this.personInputTabs.has(id) &&
          // A Send the person pressed keeps the page until its outcome is
          // read, even after the page moved on and lost its own record.
          !this.personSendPressedAt.has(id) &&
          !this.lentTabs.has(id) &&
          !(
            this.activeTabId === id &&
            this.presentation !== "minimized" &&
            this.viewport?.visible
          ) &&
          ![...this.operationClaims.values()].some((claim) =>
            claim.tabs.has(id),
          ),
      )
    );
  }

  /** Restore the person's handoff if the subsequent exact-page transfer fails. */
  async reclaimOwnedTabs(owner: string): Promise<() => void> {
    const tabs = this.ownedTabs.get(owner);
    if (!tabs) return () => {};
    this.clearPreparedFormSyncTimer(owner);
    const previous = [...tabs].map((id) => ({
      id,
      held: this.heldTabs.get(id),
      parked: this.parkedTabs.has(id),
      attention: this.parkedTabs.get(id),
      tabAttention: this.tabAttentions.get(id),
      person: this.personTabs.has(id),
      input: this.personInputTabs.has(id),
      inputAt: this.personInputAt.get(id),
    }));
    let restored = false;
    const restore = () => {
      if (restored) return;
      restored = true;
      for (const before of previous) {
        const page = this.pageMap.get(before.id);
        if (
          !this.ownedTabs.get(owner)?.has(before.id) ||
          !page ||
          page.contents.isDestroyed()
        )
          continue;
        if (before.held && !this.heldTabs.has(before.id))
          this.heldTabs.set(before.id, before.held);
        if (before.parked && !this.parkedTabs.has(before.id))
          this.parkedTabs.set(before.id, before.attention ?? null);
        if (before.tabAttention && !this.tabAttentions.has(before.id))
          this.tabAttentions.set(before.id, before.tabAttention);
        if (before.person) this.personTabs.add(before.id);
        if (before.input) this.personInputTabs.add(before.id);
        if (before.inputAt !== undefined && !this.personInputAt.has(before.id))
          this.personInputAt.set(before.id, before.inputAt);
        if (before.held || before.parked || before.person || before.input) {
          this.bridge?.releasePage(before.id);
          this.openTabForPerson(before.id);
        }
      }
    };
    for (const id of tabs) {
      this.heldTabs.delete(id);
      this.parkedTabs.delete(id);
      this.tabAttentions.delete(id);
      this.personTabs.delete(id);
    }
    try {
      await this.getOpenBrowser();
      if (this.ownerHasSendEvidence(owner)) {
        restore();
        return restore;
      }
      for (const id of tabs) {
        const page = this.pageMap.get(id);
        await this.closeTabForAutomation(id, true);
        if (this.ownerHasSendEvidence(owner)) {
          restore();
          return restore;
        }
        if (page && this.bridge) await this.bridge.reclaimPage(page);
      }
    } catch (error) {
      restore();
      throw error;
    }
    return restore;
  }

  ownerHasSendEvidence(owner: string): boolean {
    return [...(this.ownedTabs.get(owner) ?? [])].some(
      (id) => this.personSendPressedAt.has(id) || this.sentTabs.has(id),
    );
  }

  /** Called synchronously after the last send-evidence check and ownership move. */
  completeOwnedTabReclaim(owner: string): void {
    this.clearPreparedFormSyncTimer(owner);
    for (const id of this.ownedTabs.get(owner) ?? []) {
      if (this.personSendPressedAt.has(id) || this.sentTabs.has(id)) continue;
      this.personInputTabs.delete(id);
      this.personInputAt.delete(id);
    }
  }

  transferOwnedTabs(previousKey: string, nextKey: string): void {
    if (previousKey === nextKey) return;
    this.clearPreparedFormSyncTimer(previousKey);
    const tabs = this.ownedTabs.get(previousKey);
    if (!tabs) return;
    const next = this.ownedTabs.get(nextKey) ?? new Set<string>();
    for (const id of tabs) next.add(id);
    this.ownedTabs.set(nextKey, next);
    this.ownedTabs.delete(previousKey);
    this.preparedForms.delete(previousKey);
    this.preparedFormMarkedAt.delete(previousKey);
    this.questionOnlyForms.delete(previousKey);
    const priorLabel = this.discardedFormLabels.get(previousKey);
    if (priorLabel) {
      if (!this.discardedFormLabels.has(nextKey))
        this.discardedFormLabels.set(nextKey, priorLabel);
      this.discardedFormLabels.delete(previousKey);
    }
    for (const id of next) this.schedulePreparedFormSyncForTab(id);
  }

  /**
   * Releasing work preserves a person's takeover. A completed application
   * closes all its own tabs, including the one the person used to send it.
   */
  releaseOwnedTabs(owner: string, options: { finished?: boolean } = {}): void {
    this.clearPreparedFormSyncTimer(owner);
    const tabs = this.ownedTabs.get(owner);
    this.ownedTabs.delete(owner);
    this.preparedForms.delete(owner);
    this.preparedFormMarkedAt.delete(owner);
    this.questionOnlyForms.delete(owner);
    this.discardedFormLabels.delete(owner);
    for (const id of tabs ?? []) {
      if (options.finished) {
        this.heldTabs.delete(id);
        this.parkedTabs.delete(id);
        this.personTabs.delete(id);
        this.personInputTabs.delete(id);
        this.personInputAt.delete(id);
        this.personSendPressedAt.delete(id);
        this.personSendContext.delete(id);
        this.lentTabs.delete(id);
        this.applicationHandoffs.delete(id);
        this.tabAttentions.delete(id);
        if (this.attentionTabId === id) {
          this.attention = null;
          this.attentionTabId = null;
        }
      }
      if (!options.finished && this.personInputTabs.has(id)) {
        this.personTabs.add(id);
        this.bridge?.releasePage(id);
      } else this.releasedOwnedTabs.add(id);
    }
    this.closeReleasedOwnedTabs();
    this.scheduleIdleAutomationClose();
  }

  private closeReleasedOwnedTabs(): void {
    for (const id of this.releasedOwnedTabs) {
      if (
        [...this.operationClaims.values()].some((claim) => claim.tabs.has(id))
      )
        continue;
      this.closePageForAutomation(id);
      this.releasedOwnedTabs.delete(id);
    }
  }

  /**
   * A finished search source's leftover tabs (a listing a site opened in a
   * new tab, a popup) close now unless the person is looking at one. Left
   * for the person to close, they piled up to the tab limit over a long
   * search, a renderer process each, and the search then waited for a tab.
   */
  markFinishedTabs(tabIds: readonly string[]): void {
    const handoffTabs = this.parkedFlowTabs();
    for (const id of tabIds) {
      this.finishedTabs.add(id);
      if (
        handoffTabs.has(id) &&
        !this.parkedTabs.has(id) &&
        !this.lentTabs.has(id)
      )
        this.bridge?.releasePage(id);
    }
    this.closeIdleFinishedTabs({ keepActive: true });
  }

  private parkedFlowTabs(
    roots: Iterable<string> = this.parkedTabs.keys(),
  ): Set<string> {
    const tabs = new Set(roots);
    if (!tabs.size) return tabs;
    // Popups follow their openers in creation order. Keep descendants of
    // the handoff and its return path, without also keeping sibling listings.
    for (const page of this.pageMap.values())
      if (page.openerId && tabs.has(page.openerId)) tabs.add(page.id);
    for (const id of tabs) {
      const opener = this.pageMap.get(id)?.openerId;
      if (opener) tabs.add(opener);
    }
    return tabs;
  }

  private closeIdleFinishedTabs(options: { keepActive: boolean }): number {
    if (!this.finishedTabs.size) return 0;
    const handoffTabs = this.parkedFlowTabs();
    let closed = 0;
    for (const id of this.finishedTabs) {
      if (
        (options.keepActive &&
          id === this.activeTabId &&
          this.presentation !== "minimized" &&
          this.viewport?.visible) ||
        this.heldTabs.has(id) ||
        handoffTabs.has(id) ||
        this.personTabs.has(id) ||
        this.personInputTabs.has(id) ||
        this.lentTabs.has(id) ||
        [...this.operationClaims.values()].some((claim) => claim.tabs.has(id))
      )
        continue;
      this.closePage(id);
      closed += 1;
      this.finishedTabs.delete(id);
    }
    return closed;
  }

  private closeFinishedTabs(): void {
    const closed = this.closeIdleFinishedTabs({ keepActive: false });
    if (closed === 0)
      this.requestAttention({
        kind: "error",
        title: "No finished tabs to close",
        detail:
          "The open tabs are still in use or belong to you. Close a tab you no longer need to free space.",
      });
  }
  onStateChanged(listener: (state: DesktopBrowserState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  getState(): DesktopBrowserState {
    // A stopped task on another tab does not describe this page. A prepared
    // form the person owns has no interrupted task for Resume to carry on.
    const paused =
      this.activityPaused ||
      this.closedByPerson ||
      Boolean(
        this.activeTabId &&
        (this.heldTabs.get(this.activeTabId)?.length ?? 0) > 0,
      );
    const activeOperations = [...this.operations.entries()].filter(
      ([controller]) => {
        const claim = this.operationClaims.get(controller);
        return (
          !claim ||
          Boolean(this.activeTabId && claim.tabs.has(this.activeTabId))
        );
      },
    );
    const checkingSites = new Map<string, string>();
    for (const claim of this.operationClaims.values()) {
      if (!claim.checkingSite) continue;
      for (const id of claim.tabs) checkingSites.set(id, claim.checkingSite);
    }
    return DesktopBrowserStateSchema.parse({
      revision: this.revision,
      passwordPrompt: this.passwordManager?.prompt(this.activeTabId) ?? null,
      unboundSendNotice: this.unboundSendNotice,
      sourceAccessNotice: this.sourceAccessNotice,
      sentNotice: this.sentNotice,
      phase: this.closing
        ? "closing"
        : this.closed
          ? "closed"
          : this.handoverPromise
            ? "pausing"
            : this.visibleAttention()
              ? "needs_you"
              : activeOperations.length > 0
                ? "working"
                : paused
                  ? "paused"
                  : "ready",
      presentation: this.presentation,
      activeTabId: this.activeTabId,
      activity: activeOperations.at(-1)?.[1] ?? null,
      attention: this.visibleAttention(),
      automationPaused: paused,
      tabs: [...this.pageMap.values()]
        .filter((page) => !page.contents.isDestroyed())
        .map((page) => ({
          id: page.id,
          handoffTaskId: this.tabAttention(page.id)?.handoff?.id,
          checkingSite: checkingSites.get(page.id),
          title: (
            (this.applicationTabLabels.get(page.id)?.url ===
            page.contents.getURL()
              ? this.applicationTabLabels.get(page.id)?.title
              : null) ||
            page.contents.getTitle() ||
            "New tab"
          ).slice(0, 300),
          url: browserDisplayUrl(page.contents.getURL()),
          loading: page.contents.isLoading(),
          canGoBack: page.contents.navigationHistory.canGoBack(),
          canGoForward: page.contents.navigationHistory.canGoForward(),
        })),
    });
  }

  private siteIconsWatched = false;
  private coalescedEmitTimer: ReturnType<typeof setTimeout> | null = null;
  private static readonly BACKSTAGE_STATE_EMIT_COALESCE_MS = 100;
  /** Tells the app window when a site's icon lands in the cache. Once. */
  watchSiteIcons(cache: SiteIconCache): void {
    if (this.siteIconsWatched) return;
    this.siteIconsWatched = true;
    cache.onChanged(() => {
      if (this.window && !this.window.isDestroyed())
        this.window.webContents.send("browser:site-icons-changed");
    });
  }

  private clearCoalescedEmit(): void {
    if (this.coalescedEmitTimer) {
      clearTimeout(this.coalescedEmitTimer);
      this.coalescedEmitTimer = null;
    }
  }

  private scheduleCoalescedEmit(): void {
    if (this.closing || this.coalescedEmitTimer) return;
    this.coalescedEmitTimer = setTimeout(() => {
      this.coalescedEmitTimer = null;
      this.emit();
    }, EmbeddedBrowser.BACKSTAGE_STATE_EMIT_COALESCE_MS);
    this.coalescedEmitTimer.unref?.();
  }

  private emit(): void {
    this.clearCoalescedEmit();
    this.revision += 1;
    const state = this.getState();
    for (const listener of this.stateListeners) listener(state);
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send("browser:state-changed", state);
    }
  }

  getSession(): Session {
    if (this.browserSession) return this.browserSession;
    const appName = app.getName();
    const chromeUserAgent = browserUserAgent(app.userAgentFallback, appName);
    const chromeVersion =
      process.versions.chrome ||
      /Chrome\/([\d.]+)/.exec(chromeUserAgent)?.[1] ||
      "";
    // Popups adopt Chromium-created contents whose first navigation ignores
    // per-contents overrides (Electron sets them without override_in_new_tabs),
    // so the process default presents the same Chrome identity (ADR 0017).
    app.userAgentFallback = chromeUserAgent;
    const browserSession = session.fromPartition(EMBEDDED_BROWSER_PARTITION);
    this.passwords();
    browserSession.setUserAgent(chromeUserAgent);
    // Present as the Chrome this Chromium is built from: brand headers here,
    // the in-page brand list and window.chrome shape through a bridge-free
    // page preload. Google's sign-in refuses the bare Chromium identity.
    browserSession.registerPreloadScript({
      type: "frame",
      filePath: path.join(__dirname, "../preload/browser-page.cjs"),
    });
    browserSession.webRequest.onBeforeSendHeaders((details, callback) => {
      callback({
        requestHeaders: alignClientHintHeaders(
          details.requestHeaders,
          chromeVersion,
          {
            url: details.url,
            method: details.method,
            platform: process.platform,
            appName,
          },
        ),
      });
    });
    browserSession.setPermissionCheckHandler(() => false);
    browserSession.setPermissionRequestHandler(
      (contents, permission, callback) => {
        // Website capabilities are user-owned, independent of agent authority.
        const page = [...this.pageMap.values()].find(
          (item) => item.contents.id === contents?.id,
        );
        // A site asking during a run is declined quietly: the agent never
        // needs device access, and a prompt would stop the run for nothing.
        if (!page || !this.window || this.operations.size > 0) {
          callback(false);
          return;
        }
        if (this.presentation === "minimized") {
          callback(false);
          this.requestAttention({
            kind: "permission",
            title: "Website permission requested",
            detail:
              "Open the browser and click into the page to review this website’s permission request.",
          });
          return;
        }
        const supported = [
          "media",
          "geolocation",
          "notifications",
          "clipboard-sanitized-write",
        ].includes(permission);
        if (!supported) {
          callback(false);
          return;
        }
        void dialog
          .showMessageBox(this.window, {
            type: "question",
            title: "Website permission",
            message: `${new URL(contents.getURL()).hostname} wants ${permission.replaceAll("-", " ")} access.`,
            detail: "Allow only if you expected this request from the website.",
            buttons: ["Don’t allow", "Allow once"],
            defaultId: 0,
            cancelId: 0,
          })
          .then(
            (result) => callback(result.response === 1),
            () => callback(false),
          );
      },
    );
    browserSession.on("will-download", (event, item, contents) => {
      const owned = [...this.pageMap.values()].some(
        (page) => page.contents.id === contents.id,
      );
      if (
        !owned ||
        this.operations.size > 0 ||
        this.presentation === "minimized"
      ) {
        event.preventDefault();
        this.requestAttention({
          kind: "user_action",
          title: "A download needs you",
          detail:
            "Open the browser and click the download again to choose where to save it.",
        });
        return;
      }
      // Electron's native save dialog keeps filesystem selection with the user.
      item.setSaveDialogOptions({ title: "Save browser download" });
    });
    // Service workers are ordinary on modern sites. The submit guard covers
    // their requests too, so a worker starting is not a reason to stop.
    this.browserSession = browserSession;
    return browserSession;
  }

  private isPausedForPerson(): boolean {
    return this.activityPaused || this.closedByPerson || this.heldTabs.size > 0;
  }

  requestAttention(
    attention: DesktopBrowserAttention,
    tabId: string | null = this.activeTabId,
  ): void {
    this.clearIdleAutomationCloseTimer();
    if (tabId && this.parkedTabs.has(tabId)) {
      this.parkedTabs.set(tabId, attention);
    } else if (tabId) {
      this.tabAttentions.set(tabId, attention);
      if (this.attentionTabId === tabId) {
        this.attention = null;
        this.attentionTabId = null;
      }
    } else {
      this.attention = attention;
      this.attentionTabId = null;
    }
    this.emit();
  }

  /**
   * Parks one tab for the person (a sign-in or a check a search stopped
   * on). Each parked tab keeps its own banner, so a second hand-off never
   * replaces the first, and the tab is hidden from automation until it is
   * handed back or closed.
   */
  parkTab(tabId: string, attention: DesktopBrowserAttention): void {
    this.clearIdleAutomationCloseTimer();
    if (!this.pageMap.has(tabId)) {
      this.requestAttention(attention, tabId);
      return;
    }
    this.parkedTabs.set(tabId, attention);
    this.bridge?.releasePage(tabId);
    this.openTabForPerson(tabId);
    this.emit();
  }

  /**
   * Opens a parked step's page again when its tab is gone (the app
   * restarted, or the tab was closed): a new tab at the parked address,
   * parked for the person like the original. It takes the old tab's id when
   * given, so the request that saved that id stays bound to it: the sign-in
   * watcher, the step check and Cancel all find this tab.
   */
  reopenParkedTab(
    url: string,
    tabId: string | null,
    attention: DesktopBrowserAttention,
  ): string {
    this.clearIdleAutomationCloseTimer();
    if (
      tabId &&
      (!attention.handoff?.source ||
        this.sourceHandoffTab(attention.handoff.id) === tabId) &&
      this.showTab(tabId)
    )
      return tabId;
    const page = this.createPage(
      url,
      undefined,
      undefined,
      (id) => this.parkedTabs.set(id, attention),
      tabId ?? undefined,
    );
    this.bridge?.releasePage(page.id);
    this.showTab(page.id);
    return page.id;
  }

  isTabParked(tabId: string): boolean {
    return this.parkedTabs.has(tabId);
  }

  sourceHandoffTab(taskId: number): string | null {
    for (const [id, notice] of this.parkedTabs) {
      if (
        notice?.handoff?.source &&
        notice.handoff.id === taskId &&
        this.pageMap.get(id)?.contents.isDestroyed() === false
      )
        return id;
    }
    return null;
  }

  /** A person finished a reopened step. Bind that exact tab to the new
   * attempt before Playwright reconnects, even after a cross-site redirect. */
  async claimApplicationHandoff(
    tabId: string,
    taskId: number,
    owner: string,
  ): Promise<boolean> {
    const page = this.pageMap.get(tabId);
    if (!page || page.contents.isDestroyed()) return false;
    const bound = this.parkedTabs.get(tabId)?.handoff;
    if (
      bound?.id !== taskId ||
      bound.source ||
      this.isApplicationTab(tabId) ||
      this.getApplicationTabIds(owner).length
    ) {
      throw new Error(
        "The application tab changed. Open this step again from Needs you.",
      );
    }
    const owned = new Set([tabId]);
    // Reclaim temporarily removes the park before reconnecting. A cleanup
    // running during that await must never close the solved page.
    this.finishedTabs.delete(tabId);
    this.ownedTabs.set(owner, owned);
    try {
      const restore = await this.reclaimOwnedTabs(owner);
      if (this.ownerHasSendEvidence(owner)) {
        restore();
        throw new Error(
          "The application may already have been sent. Check its status in Applications.",
        );
      }
      if (this.pageMap.get(tabId) !== page || page.contents.isDestroyed()) {
        if (this.ownedTabs.get(owner) === owned) this.ownedTabs.delete(owner);
        return false;
      }
      return true;
    } catch (error) {
      if (this.ownedTabs.get(owner) === owned) this.ownedTabs.delete(owner);
      throw error;
    }
  }

  /** Shows one tab to the person (a parked tab opened from Needs you). */
  showTab(tabId: string): boolean {
    if (!this.pageMap.has(tabId)) return false;
    this.clearIdleAutomationCloseTimer();
    this.closed = false;
    this.setPresentation("peek");
    this.selectPage(tabId);
    return true;
  }

  /**
   * Runs `script` in one tab and returns its value along with the tab's
   * address. Reads only; used to check a parked tab without automation.
   */
  async readTab<T>(
    tabId: string,
    script: string,
    frameTreeNodeId?: number,
  ): Promise<{ url: string; value: T } | null> {
    const page = this.pageMap.get(tabId);
    if (!page || page.contents.isDestroyed() || page.contents.isLoading())
      return null;
    const frame =
      frameTreeNodeId === undefined
        ? null
        : page.contents.mainFrame.framesInSubtree.find(
            (candidate) => candidate.frameTreeNodeId === frameTreeNodeId,
          );
    if (frameTreeNodeId !== undefined && !frame) return null;
    const url = frame ? frame.url : page.contents.getURL();
    await this.noteAutomationCommand(tabId, true, false);
    const idle = createConnectionIdleTimeout(15_000);
    const progress = (_event: Electron.Event, method: string) => {
      if (
        [
          "Network.dataReceived",
          "Network.responseReceived",
          "Network.loadingFinished",
          "DOM.documentUpdated",
        ].includes(method)
      )
        idle.progress();
    };
    page.contents.debugger.on?.("message", progress);
    let rejectIdle!: () => void;
    const silent = new Promise<never>((_resolve, reject) => {
      rejectIdle = () =>
        reject(new Error("The page connection stopped responding."));
      idle.signal.addEventListener("abort", rejectIdle, { once: true });
    });
    try {
      const value = (await Promise.race([
        frame
          ? frame.executeJavaScript(script, false)
          : page.contents.executeJavaScript(script, false),
        silent,
      ])) as T;
      return { url, value };
    } finally {
      idle.cleanup();
      idle.signal.removeEventListener("abort", rejectIdle);
      page.contents.debugger.off?.("message", progress);
      await this.noteAutomationCommand(tabId, false, false);
      this.syncTabLifecycle(page);
    }
  }

  private handleUserInput(
    tabId: string,
    kind: "pointer" | "key",
    key?: { code: string; key: string },
  ): void {
    const page = this.pageMap.get(tabId);
    if (!page) return;
    if (kind === "pointer") {
      // Every press automation sends is noted before it reaches the page,
      // so a mouse-down with no noted press behind it is the person's own
      // click, even a second click without moving the pointer or one just
      // after the agent's own input.
      if (this.agentPresses.claimPress(page.id)) return;
      if (!this.isPointerOverPage(page)) return;
    } else {
      if (key && this.agentPresses.claimKey(page.id, key)) return;
    }
    this.notePersonInput(page.id);
    if (this.lentTabs.has(page.id)) {
      // The person's click or key in a lent tab takes it back from the
      // assistant, and only from the assistant (ADR 0038).
      this.revokeLoan(page.id, "You took this tab back.");
      if (this.personTabs.has(page.id)) return;
    }
    const focusAction = getEmbeddedBrowserFocusAction({
      focusedTabId: page.id,
      operations: this.describeOperations(),
      parked: this.parkedTabs.has(page.id),
      // A tab the person opened is already theirs; no run works there.
      held: this.heldTabs.has(page.id) || this.personTabs.has(page.id),
      bannerOnTab:
        (this.parkedTabs.get(page.id) ?? null) !== null ||
        this.tabAttentions.has(page.id) ||
        (this.attention !== null && this.attentionTabId === page.id),
      handoverPending: this.handoverPromise !== null,
    });
    if (focusAction.type === "dismiss_attention") {
      // Dismiss transient notices on input. A bound task keeps its action.
      if (
        this.parkedTabs.has(page.id) &&
        !this.parkedTabs.get(page.id)?.handoff
      )
        this.parkedTabs.set(page.id, null);
      if (
        this.tabAttentions.has(page.id) &&
        !this.tabAttentions.get(page.id)?.handoff
      )
        this.tabAttentions.delete(page.id);
      if (this.attentionTabId === page.id) {
        this.attention = null;
        this.attentionTabId = null;
      }
      this.emit();
    } else if (focusAction.type === "take_tab") {
      this.takeTab(page.id, focusAction.operationIds);
    }
  }

  /** Called only after the native input ledger has excluded automation. */
  private notePersonInput(tabId: string): void {
    this.clearIdleAutomationCloseTimer();
    const applicationKeys = [...this.ownedTabs.entries()]
      .filter(([, tabs]) => tabs.has(tabId))
      .map(([key]) => key);
    traceEvent("operator_action", {
      tabId,
      applicationKeys,
      source: "native user input ledger",
    });
    this.personInputTabs.add(tabId);
    this.personInputAt.set(tabId, Date.now());
    // An idle prepared form has no running claim, but its guard and network
    // interception still belong to automation. Release that exact tab first.
    const owned = [...this.ownedTabs.values()].some((tabs) => tabs.has(tabId));
    if (owned && !this.heldTabs.has(tabId)) {
      const claims = this.describeOperations().filter((operation) =>
        operation.tabIds.includes(tabId),
      );
      this.takeTab(
        tabId,
        claims.map((claim) => claim.id),
      );
    } else this.openTabForPerson(tabId);
    this.schedulePreparedFormSyncForTab(tabId);
  }

  async readApplicationPageWithPerson(
    owner: string,
  ): Promise<RawApplyPage | null> {
    const tabs = [...(this.ownedTabs.get(owner) ?? [])].filter((id) =>
      this.personInputTabs.has(id),
    );
    if (tabs.length !== 1) return null;
    const context = this.personSendContext.get(tabs[0]!);
    // The person can detach CDP while signing in. Read the exact owned native
    // page with the same DOM collector, including checked challenge controls.
    const read = await this.readTab<
      Omit<RawApplyPage, "stepLabel" | "openedTabs">
    >(
      tabs[0]!,
      `(() => {
        const selector = ${JSON.stringify(Object.values(APPLY_PAGE_SELECTORS).join(", "))};
        const elements = [];
        const collect = (root) => {
          elements.push(...root.querySelectorAll(selector));
          for (const element of root.querySelectorAll('*'))
            if (element.shadowRoot) collect(element.shadowRoot);
        };
        collect(document);
        return (${collectApplyDocumentSnapshot.toString()})(elements, ${JSON.stringify(APPLY_PAGE_SELECTORS)},true);
      })()`,
      context?.frameTreeNodeId,
    );
    if (!read) return null;
    // Only the native input-gated observation establishes a person's send.
    // A page script or an intermediate form can write the raw guard timestamp.
    const snapshot = { ...read.value };
    delete snapshot.sendPressedAt;
    delete snapshot.sendConfirmationBefore;
    delete snapshot.sendOrigin;
    const pressedAt = this.personSendPressedAt.get(tabs[0]!) ?? 0;
    return {
      ...snapshot,
      url: read.url,
      stepLabel: null,
      openedTabs: [],
      ...(pressedAt
        ? {
            sendPressedAt: new Date(pressedAt).toISOString(),
            ...(context?.confirmationBefore
              ? { sendConfirmationBefore: context.confirmationBefore }
              : {}),
            ...(context?.origin ? { sendOrigin: context.origin } : {}),
          }
        : {}),
    };
  }

  applicationPageWithPerson(owner: string): boolean {
    return [...(this.ownedTabs.get(owner) ?? [])].some((id) =>
      this.personInputTabs.has(id),
    );
  }
  retainedApplicationTab(owner: string): string | undefined {
    const tabs = this.getApplicationTabIds(owner);
    const hasAttention = (id: string) =>
      this.applicationHandoffs.has(id) || this.tabAttentions.has(id);
    if (this.activeTabId && tabs.includes(this.activeTabId)) {
      if (hasAttention(this.activeTabId) || !tabs.some(hasAttention))
        return this.activeTabId;
    }
    const attentionTab = tabs.findLast(hasAttention);
    if (attentionTab) return attentionTab;
    return this.activeTabId && tabs.includes(this.activeTabId)
      ? this.activeTabId
      : tabs.at(-1);
  }
  focusRetainedApplicationPage(owner: string): boolean {
    const tab = this.retainedApplicationTab(owner);
    return tab ? this.showTab(tab) : false;
  }

  /** Every open tab, the person's own included; the limit counts them all. */
  openTabCount(): number {
    return [...this.pageMap.values()].filter(
      (page) => !page.contents.isDestroyed(),
    ).length;
  }

  /** Waiting forms keep their renderers and attachments but release working capacity. */
  workingTabCount(): number {
    const working = new Set(
      [...this.operationClaims.values()].flatMap((claim) => [...claim.tabs]),
    );
    const waiting = new Set(
      [...this.ownedTabs.values()].flatMap((tabs) => [...tabs]),
    );
    return [...this.pageMap.values()].filter(
      (page) =>
        !page.contents.isDestroyed() &&
        (working.has(page.id) ||
          (!this.parkedTabs.has(page.id) &&
            !waiting.has(page.id) &&
            !this.personTabs.has(page.id) &&
            !this.heldTabs.has(page.id))),
    ).length;
  }

  private isWaitingTab(id: string): boolean {
    return (
      (this.parkedTabs.has(id) ||
        [...this.ownedTabs.values()].some((tabs) => tabs.has(id))) &&
      ![...this.operationClaims.values()].some((claim) => claim.tabs.has(id))
    );
  }

  private isTabIdle(id: string): boolean {
    return (
      !this.automationCommands.has(id) && !this.automationIdleUntil.has(id)
    );
  }

  private clearFocusReleaseTimer(id: string): void {
    this.focusReleaseUntil.delete(id);
    const timer = this.focusReleaseTimers.get(id);
    if (timer) clearTimeout(timer);
    this.focusReleaseTimers.delete(id);
  }

  private scheduleFocusReleaseCheck(id: string): void {
    this.focusReleaseUntil.set(id, Date.now() + FOCUS_RELEASE_COALESCE_MS);
    if (this.focusReleaseTimers.has(id)) return;
    const arm = (delayMs: number) => {
      const timer = setTimeout(() => {
        this.focusReleaseTimers.delete(id);
        const until = this.focusReleaseUntil.get(id);
        if (
          until === undefined ||
          this.focusedAutomationCommands.has(id) ||
          !this.focusEmulationDesired.get(id)
        ) {
          this.focusReleaseUntil.delete(id);
          return;
        }
        const remaining = until - Date.now();
        if (remaining > 0) {
          arm(remaining);
          return;
        }
        this.focusReleaseUntil.delete(id);
        void this.flushFocusRelease(id).catch(() => undefined);
      }, delayMs);
      timer.unref();
      this.focusReleaseTimers.set(id, timer);
    };
    arm(FOCUS_RELEASE_COALESCE_MS);
  }

  private scheduleAutomationIdleCheck(page: BrowserPage): void {
    const id = page.id;
    this.automationIdleUntil.set(id, Date.now() + 10_000);
    if (this.automationIdleTimers.has(id)) return;
    const arm = (delayMs: number) => {
      const timer = setTimeout(() => {
        this.automationIdleTimers.delete(id);
        const until = this.automationIdleUntil.get(id);
        if (until === undefined) return;
        const remaining = until - Date.now();
        if (remaining > 0) {
          arm(remaining);
          return;
        }
        this.automationIdleUntil.delete(id);
        if (!page.contents.isDestroyed()) this.syncTabLifecycle(page);
      }, delayMs);
      timer.unref();
      this.automationIdleTimers.set(id, timer);
    };
    arm(10_000);
  }

  private transitionFocusEmulation(
    page: BrowserPage,
    enabled: boolean,
    after?: Promise<void>,
  ): Promise<void> {
    const id = page.id;
    const previous = this.focusEmulationSync.get(id);
    const ready = after
      ? previous
        ? after.then(() => previous.catch(() => undefined))
        : after
      : (previous?.catch(() => undefined) ?? Promise.resolve());
    const run = ready.then(async () => {
      if (page.contents.isDestroyed()) return;
      if (!enabled && !page.contents.debugger.isAttached()) return;
      this.bridge?.noteFocusEmulation?.(id, enabled);
      try {
        await page.contents.debugger.sendCommand(
          "Emulation.setFocusEmulationEnabled",
          { enabled },
        );
      } catch (error) {
        this.bridge?.noteFocusEmulation?.(id, !enabled);
        if (this.focusEmulationDesired.get(id) === enabled) {
          if (enabled) this.focusEmulationDesired.delete(id);
          else this.focusEmulationDesired.set(id, true);
        }
        throw error;
      }
    });
    this.focusEmulationSync.set(id, run);
    const clear = () => {
      if (this.focusEmulationSync.get(id) === run) {
        this.focusEmulationSync.delete(id);
      }
    };
    // The caller receives the original failure. Cleanup must not create
    // another rejected promise when the tab closes mid-command.
    void run.then(clear, clear);
    return run;
  }

  private flushFocusRelease(id: string): Promise<void> {
    this.clearFocusReleaseTimer(id);
    if (
      this.focusedAutomationCommands.has(id) ||
      !this.focusEmulationDesired.get(id)
    )
      return Promise.resolve();
    this.focusEmulationDesired.delete(id);
    const page = this.pageMap.get(id);
    if (
      !page ||
      page.contents.isDestroyed() ||
      !page.contents.debugger.isAttached()
    )
      return Promise.resolve();
    return this.transitionFocusEmulation(page, false);
  }

  private noteAutomationCommand(
    id: string,
    active: boolean,
    emulateFocus = true,
    settle = emulateFocus,
  ): Promise<void> {
    return (
      this.noteAutomationCommandFast(id, active, emulateFocus, settle) ??
      Promise.resolve()
    );
  }

  /**
   * Synchronous fast path for rapid sequential CDP commands: returns undefined
   * (avoiding Promise allocation and microtask hops) when the page is already
   * awake and no focus transition is required or in flight.
   */
  private noteAutomationCommandFast(
    id: string,
    active: boolean,
    emulateFocus = true,
    settle = emulateFocus,
  ): void | Promise<void> {
    const page = this.pageMap.get(id);
    if (!page || page.contents.isDestroyed()) return;
    if (settle && active) {
      this.automationIdleUntil.delete(id);
    }
    if (emulateFocus) {
      const focused = Math.max(
        0,
        (this.focusedAutomationCommands.get(id) ?? 0) + (active ? 1 : -1),
      );
      if (focused) {
        this.focusedAutomationCommands.set(id, focused);
        this.focusReleaseUntil.delete(id);
      } else {
        this.focusedAutomationCommands.delete(id);
      }
    }
    const hasFocused = this.focusedAutomationCommands.has(id);
    const wasDesired = this.focusEmulationDesired.get(id) === true;
    const enableFocusNow = emulateFocus && hasFocused && !wasDesired;
    const scheduleFocusRelease = emulateFocus && !hasFocused && wasDesired;
    if (enableFocusNow) this.focusEmulationDesired.set(id, true);
    const hadCount = this.automationCommands.get(id) ?? 0;
    const count = Math.max(0, hadCount + (active ? 1 : -1));
    if (!active && settle) {
      // Let field autosaves settle before freezing, without keeping focus or
      // painting hidden tabs. Native reads do not cancel this settling window.
      this.scheduleAutomationIdleCheck(page);
    }
    const syncFocus = (after?: Promise<void>): void | Promise<void> => {
      if (enableFocusNow)
        return this.transitionFocusEmulation(page, true, after);
      const previous = this.focusEmulationSync.get(id);
      // Pipelined commands (e.g. mouseMoved -> mousePressed -> mouseReleased)
      // must await the in-flight focus transition in arrival order rather than
      // overtaking the command that started it.
      if (emulateFocus && previous) {
        return after ? after.then(() => previous) : previous;
      }
      return after;
    };
    if (scheduleFocusRelease) {
      this.scheduleFocusReleaseCheck(id);
    }
    if (count > 0) {
      this.automationCommands.set(id, count);
      const epoch = this.pageLifecycleEpoch.get(id) ?? 0;
      const wake = this.pageKnownActive.has(id)
        ? undefined
        : this.tabLifecycle.setFrozen(page.contents, false).then(() => {
            if (
              !page.contents.isDestroyed() &&
              (this.pageLifecycleEpoch.get(id) ?? 0) === epoch
            )
              this.pageKnownActive.add(id);
          });
      return syncFocus(wake);
    }
    this.automationCommands.delete(id);
    const syncAfter = () => {
      if (active || !settle || hadCount === 0) this.syncTabLifecycle(page);
    };
    if (emulateFocus && this.focusEmulationSync.has(id)) {
      const pending = syncFocus();
      if (pending) return pending.then(syncAfter);
    }
    syncAfter();
  }

  private syncTabLifecycle(page: BrowserPage): void {
    if (page.contents.isDestroyed()) return;
    const visible =
      !this.closed &&
      !this.closing &&
      this.presentation !== "minimized" &&
      this.viewport?.visible &&
      this.activeTabId === page.id;
    // A tab handed to the person is theirs: it is only throttled in the
    // background, never frozen, so an upload or sign-in they started keeps
    // going while they look at another tab.
    const retained =
      !this.personTabs.has(page.id) &&
      (this.isWaitingTab(page.id) ||
        this.heldTabs.has(page.id) ||
        this.finishedTabs.has(page.id));
    const working = [...this.operationClaims.values()].some((claim) =>
      claim.tabs.has(page.id),
    );
    const frozen =
      retained &&
      !working &&
      !visible &&
      !page.contents.isLoading() &&
      this.isTabIdle(page.id);
    if (frozen) {
      this.pageLifecycleEpoch.set(
        page.id,
        (this.pageLifecycleEpoch.get(page.id) ?? 0) + 1,
      );
      this.pageKnownActive.delete(page.id);
      this.clearFocusReleaseTimer(page.id);
      this.focusEmulationDesired.delete(page.id);
    }
    const epoch = this.pageLifecycleEpoch.get(page.id) ?? 0;
    void this.tabLifecycle
      .setFrozen(page.contents, frozen)
      .then(() => {
        if (
          !frozen &&
          !page.contents.isDestroyed() &&
          (this.pageLifecycleEpoch.get(page.id) ?? 0) === epoch
        )
          this.pageKnownActive.add(page.id);
      })
      .catch(() => undefined);
  }

  private memoryCleanup: Promise<void> | null = null;
  private memoryCleanupPending = false;
  private memoryCleanupDeferExcess = false;
  private memoryCleanupContinuationTimer: ReturnType<typeof setTimeout> | null =
    null;
  private memoryCleanupIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private memoryCleanupRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private memoryCleanupWaitingForCapacity = false;
  private lastMemoryCleanupAt = 0;
  private lastMemorySampleAt = 0;

  private clearMemoryCleanupContinuation(): void {
    if (this.memoryCleanupContinuationTimer !== null) {
      clearTimeout(this.memoryCleanupContinuationTimer);
      this.memoryCleanupContinuationTimer = null;
    }
    if (this.memoryCleanupIdleTimer !== null) {
      clearTimeout(this.memoryCleanupIdleTimer);
      this.memoryCleanupIdleTimer = null;
    }
    if (this.memoryCleanupRetryTimer !== null) {
      clearTimeout(this.memoryCleanupRetryTimer);
      this.memoryCleanupRetryTimer = null;
    }
  }

  private scheduleDeferredReclaimRetry(
    delayMs: number,
    deferExcessWhileActive: boolean,
  ): void {
    if (this.closing) return;
    if (this.memoryCleanupRetryTimer !== null) return;
    this.memoryCleanupRetryTimer = setTimeout(() => {
      this.memoryCleanupRetryTimer = null;
      if (this.closing) return;
      void this.runReduceWaitingFormMemory(true, {
        deferExcessWhileActive,
      }).catch(() => undefined);
    }, Math.max(1, delayMs));
    this.memoryCleanupRetryTimer.unref();
  }

  private scheduleMemoryCleanupContinuation(deferExcessWhileActive: boolean): void {
    if (this.closing) return;
    if (this.memoryCleanupContinuationTimer !== null) return;
    this.memoryCleanupContinuationTimer = setTimeout(() => {
      this.memoryCleanupContinuationTimer = null;
      if (this.closing) return;
      void this.runReduceWaitingFormMemory(true, {
        deferExcessWhileActive,
      }).catch(() => undefined);
    }, 0);
    this.memoryCleanupContinuationTimer.unref?.();
  }

  private scheduleIdleMemoryCleanup(): void {
    if (this.closing) return;
    if (this.memoryCleanupIdleTimer !== null) return;
    this.memoryCleanupIdleTimer = setTimeout(() => {
      this.memoryCleanupIdleTimer = null;
      if (this.closing) return;
      void this.runReduceWaitingFormMemory(false, {
        deferExcessWhileActive: true,
      }).catch(() => undefined);
    }, MEMORY_CLEANUP_QUIET_MS);
    this.memoryCleanupIdleTimer.unref();
  }

  private hasWaitingFormTabs(): boolean {
    for (const page of this.pageMap.values()) {
      if (!page.contents.isDestroyed() && this.isWaitingFormTab(page.id))
        return true;
    }
    return false;
  }

  /**
   * A retained application form has its own reclamation target. Only forms
   * with a verified exact refill can be discarded. A search page parked for
   * the person (a sign-in or a site check) is not a form; counting two such
   * pages (530 and 600 MB on a check page) filled the budget and held every
   * other source of a search at "Waiting for a free tab" (ADR 0051).
   */
  private isWaitingFormTab(id: string): boolean {
    return (
      [...this.ownedTabs.values()].some(
        (tabs) => tabs.has(id) && !this.reclaimedTabs.has(tabs),
      ) &&
      ![...this.operationClaims.values()].some((claim) => claim.tabs.has(id))
    );
  }

  /** Read native process metrics; no page content or answer leaves its renderer. */
  getWaitingFormMemory(): WaitingFormMemory {
    const tabs = [...this.pageMap.values()].filter(
      (page) => !page.contents.isDestroyed() && this.isWaitingFormTab(page.id),
    );
    return measureWaitingFormMemory({
      recordedAt: new Date().toISOString(),
      tabs: tabs.map((page) => {
        const subframeProcessIds =
          page.contents.mainFrame?.framesInSubtree
            ?.map((frame) =>
              "osProcessId" in frame && typeof frame.osProcessId === "number"
                ? frame.osProcessId
                : null,
            )
            .filter((pid): pid is number => pid !== null && pid > 0) ?? [];
        return {
          tabId: page.id,
          processId: page.contents.getOSProcessId(),
          ...(subframeProcessIds.length > 0 ? { subframeProcessIds } : {}),
          backgroundThrottled: page.contents.getBackgroundThrottling(),
        };
      }),
      processes: tabs.length ? (app.getAppMetrics?.() ?? []) : [],
      budgetBytes:
        Math.max(1, this.liveWaitingLimit) * WAITING_FORM_BUDGET_PER_PAGE,
    });
  }

  async reduceWaitingFormMemory(): Promise<WaitingFormMemory> {
    return this.runReduceWaitingFormMemory(false, {
      deferExcessWhileActive: false,
    });
  }

  private async runReduceWaitingFormMemory(
    _continuation: boolean,
    options?: { deferExcessWhileActive?: boolean },
  ): Promise<WaitingFormMemory> {
    const deferExcessWhileActive = options?.deferExcessWhileActive ?? false;
    if (this.closing) return this.getWaitingFormMemory();
    if (!deferExcessWhileActive) this.memoryCleanupDeferExcess = false;
    this.clearMemoryCleanupContinuation();
    if (this.memoryCleanup) {
      this.memoryCleanupPending = true;
      await this.memoryCleanup;
      return this.getWaitingFormMemory();
    }
    const deferExcess = () =>
      this.memoryCleanupDeferExcess && this.operations.size > 0;
    this.memoryCleanupDeferExcess = deferExcessWhileActive;
    // Live pages past the most recent `liveWaitingLimit`: the ones to close.
    // During active automation, allow a small burst buffer before reclaiming
    // overflow so short waves stay contention-free without unbounded tab growth.
    // A page that could not close never makes a more recent one close.
    const beyondLimit = () => {
      const effectiveLimit = deferExcess()
        ? this.liveWaitingLimit + this.activeWaitingHeadroom()
        : this.liveWaitingLimit;
      return new Set(
        [...this.waitingFormsBeyond(effectiveLimit)].filter(
          (owner) =>
            // A held page alone is no reason to collect every hidden
            // renderer's heap after each operation.
            this.canDiscardPreparedForm(owner) &&
            !this.isReclaimDeferred(owner),
        ),
      );
    };
    const tooManyForms = () => beyondLimit().size > 0;
    let memory = this.getWaitingFormMemory();
    this.lastMemorySampleAt = Date.now();
    const memoryPressure = () =>
      waitingFormsOverBudget(memory) ||
      this.openTabCount() >= MAX_TOTAL_TABS - 2;
    const needsReclaim = () => tooManyForms() || memoryPressure();
    const nextReclaimCandidate = (): string | null => {
      if (!this.reclaimPreparedForm) return null;
      const pressure = memoryPressure();
      const excess = beyondLimit();
      if (!pressure && excess.size === 0) return null;
      const candidates = this.liveWaitingForms()
        .filter(
          (owner) =>
            (pressure || excess.has(owner)) &&
            this.canDiscardPreparedForm(owner) &&
            !this.isReclaimDeferred(owner),
        )
        .sort((a, b) => {
          // Question-only forms close directly without opening a duplicate
          // verification renderer; drain them first to drop memory immediately.
          const aQuestionOnly = this.questionOnlyForms.has(a) ? 0 : 1;
          const bQuestionOnly = this.questionOnlyForms.has(b) ? 0 : 1;
          if (aQuestionOnly !== bQuestionOnly)
            return aQuestionOnly - bQuestionOnly;
          return (
            (this.preparedForms.get(a) ?? 0) - (this.preparedForms.get(b) ?? 0)
          );
        });
      return candidates[0] ?? null;
    };
    const soonestFreshDeferralDelayMs = (): number | null => {
      if (!this.reclaimPreparedForm) return null;
      const effectiveLimit = deferExcess()
        ? this.liveWaitingLimit + this.activeWaitingHeadroom()
        : this.liveWaitingLimit;
      const pressure = memoryPressure();
      const ordered = this.liveWaitingForms().sort(
        (a, b) =>
          (this.preparedForms.get(b) ?? 0) - (this.preparedForms.get(a) ?? 0),
      );
      const excess = this.waitingFormsBeyond(effectiveLimit);
      const now = Date.now();
      let soonest: number | null = null;
      for (const owner of ordered) {
        if (!pressure && !excess.has(owner)) continue;
        if (!this.canDiscardPreparedForm(owner)) continue;
        const markedAt = this.preparedFormMarkedAt.get(owner) ?? 0;
        if (now - markedAt >= FRESH_PREPARED_WINDOW_MS) continue;
        const tabs = this.ownedTabs.get(owner);
        const retryAfter = tabs && this.deferredReclaims.get(tabs);
        if (retryAfter !== undefined && now <= retryAfter) {
          const delay = Math.max(1, retryAfter - now + 25);
          soonest = soonest === null ? delay : Math.min(soonest, delay);
        }
      }
      return soonest;
    };
    const shouldStartPass = (): boolean => {
      if (this.closing) return false;
      if (!needsReclaim()) return false;
      if (tooManyForms() || nextReclaimCandidate() !== null) return true;
      return Date.now() - this.lastMemoryCleanupAt > MEMORY_CLEANUP_INTERVAL_MS;
    };
    if (!shouldStartPass()) {
      const retryDelay = soonestFreshDeferralDelayMs();
      if (retryDelay !== null) {
        this.scheduleDeferredReclaimRetry(retryDelay, deferExcessWhileActive);
      }
      return memory;
    }
    this.memoryCleanupPending = true;
    this.memoryCleanup = (async () => {
      let firstPass = true;
      while (this.memoryCleanupPending && !this.closing) {
        this.memoryCleanupPending = false;
        if (!firstPass) {
          memory = this.getWaitingFormMemory();
          this.lastMemorySampleAt = Date.now();
          if (!shouldStartPass()) {
            const pendingFreshRetryMs = soonestFreshDeferralDelayMs();
            if (pendingFreshRetryMs !== null) {
              this.scheduleDeferredReclaimRetry(
                pendingFreshRetryMs,
                this.memoryCleanupDeferExcess,
              );
            }
            break;
          }
        }
        firstPass = false;
        this.memoryCleanupWaitingForCapacity = false;
        const started = Date.now();
        let attemptedInSlice = 0;
        let sliced = false;
        let freshDeferralRetryMs: number | null = null;
        while (!this.closing) {
          const owner = nextReclaimCandidate();
          if (!owner) break;
          // Exact refill verification needs a temporary working tab. Wait
          // for one rather than treating a full browser as an unsafe form.
          // Question-only forms close directly without opening a duplicate tab.
          if (!this.questionOnlyForms.has(owner) && !this.hasTabCapacity()) {
            this.memoryCleanupWaitingForCapacity = true;
            break;
          }
          if (
            attemptedInSlice > 0 &&
            Date.now() - started > MEMORY_CLEANUP_SLICE_MS
          ) {
            sliced = true;
            break;
          }
          const tabs = this.ownedTabs.get(owner);
          if (!tabs) continue;
          const label = [...tabs]
            .map((id) => this.applicationTabLabels.get(id))
            .find((value) => value !== undefined);
          attemptedInSlice += 1;
          const discarded = await this.reclaimPreparedForm!(
            owner,
            () =>
              this.ownedTabs.get(owner) === tabs &&
              this.canDiscardPreparedForm(owner),
          ).catch(() => false);
          if (discarded) {
            this.reclaimedTabs.add(tabs);
            const currentTabs = this.ownedTabs.get(owner);
            if (label && (!currentTabs || currentTabs === tabs))
              this.discardedFormLabels.set(owner, label);
          } else if (this.ownedTabs.get(owner) === tabs) {
            const markedAt = this.preparedFormMarkedAt.get(owner) ?? 0;
            const isFresh = Date.now() - markedAt < FRESH_PREPARED_WINDOW_MS;
            const deferralMs = isFresh
              ? DEFERRED_FRESH_RECLAIM_MS
              : MEMORY_CLEANUP_INTERVAL_MS;
            this.deferredReclaims.set(tabs, Date.now() + deferralMs);
            if (isFresh) {
              freshDeferralRetryMs =
                freshDeferralRetryMs === null
                  ? deferralMs + 25
                  : Math.min(freshDeferralRetryMs, deferralMs + 25);
            }
          }
          // Re-sample only after yielding to work that may change the pages.
          memory = this.getWaitingFormMemory();
        }
        if (sliced) {
          // Remaining eligible forms continue on the next turn so
          // time-slicing never strands waiting pages or blocks concurrent callers.
          this.memoryCleanupPending = false;
          if (nextReclaimCandidate() !== null)
            this.scheduleMemoryCleanupContinuation(
              this.memoryCleanupDeferExcess,
            );
          else {
            const pendingFreshRetryMs =
              freshDeferralRetryMs ?? soonestFreshDeferralDelayMs();
            if (pendingFreshRetryMs !== null) {
              this.scheduleDeferredReclaimRetry(
                pendingFreshRetryMs,
                this.memoryCleanupDeferExcess,
              );
            }
          }
          break;
        }
        const pendingFreshRetryMs =
          freshDeferralRetryMs ?? soonestFreshDeferralDelayMs();
        if (pendingFreshRetryMs !== null && !this.memoryCleanupPending) {
          this.scheduleDeferredReclaimRetry(
            pendingFreshRetryMs,
            this.memoryCleanupDeferExcess,
          );
        }
        if (this.memoryCleanupPending) continue;
        if (this.closing || !needsReclaim()) continue;
        if (
          Date.now() - this.lastMemoryCleanupAt <= MEMORY_CLEANUP_INTERVAL_MS
        )
          continue;
        // Unsupported forms keep their exact page; reclaim unreachable objects
        // without retrying an AI preparation or changing their answers.
        this.lastMemoryCleanupAt = Date.now();
        const hidden = memory.tabs.filter(
          (tab) =>
            tab.tabId !== this.activeTabId || this.presentation === "minimized",
        );
        await Promise.all(
          hidden.map(async ({ tabId }) => {
            const page = this.pageMap.get(tabId);
            if (
              !page ||
              page.contents.isDestroyed() ||
              !this.isWaitingTab(tabId)
            )
              return;
            // Only unreachable objects are collected. The live DOM, selected files,
            // session and form answers remain in the same tab.
            if (page.contents.debugger.isAttached()) {
              let deadline: ReturnType<typeof setTimeout> | undefined;
              await Promise.race([
                page.contents.debugger
                  .sendCommand("HeapProfiler.collectGarbage")
                  .catch(() => undefined),
                new Promise<void>((resolve) => {
                  deadline = setTimeout(resolve, 2_000);
                  deadline.unref?.();
                }),
              ]).finally(() => clearTimeout(deadline));
            }
          }),
        );
      }
    })().finally(() => {
      this.memoryCleanup = null;
      this.memoryCleanupPending = false;
      this.memoryCleanupDeferExcess = false;
      this.scheduleIdleAutomationClose();
    });
    await this.memoryCleanup;
    return this.getWaitingFormMemory();
  }

  hasAutomationTabCapacity(reservedTabs = 0): boolean {
    const nearTabLimit =
      this.openTabCount() + reservedTabs >= MAX_TOTAL_TABS - 2;
    const activeWaitingOverflow =
      this.waitingFormsBeyond(
        this.liveWaitingLimit + this.activeWaitingHeadroom(),
      ).size > 0;
    if (
      nearTabLimit ||
      activeWaitingOverflow ||
      (this.hasWaitingFormTabs() &&
        (this.lastMemorySampleAt === 0 ||
          Date.now() - this.lastMemorySampleAt > MEMORY_SAMPLE_INTERVAL_MS))
    ) {
      if (nearTabLimit || activeWaitingOverflow) {
        void this.runReduceWaitingFormMemory(false, {
          deferExcessWhileActive: true,
        }).catch(() => undefined);
      } else {
        const memory = this.getWaitingFormMemory();
        this.lastMemorySampleAt = Date.now();
        if (waitingFormsOverBudget(memory))
          void this.runReduceWaitingFormMemory(false, {
            deferExcessWhileActive: true,
          }).catch(() => undefined);
      }
    }
    // Finished search tabs give way before a search waits for a free tab;
    // they close asynchronously, so the room shows at the next check.
    if (!this.hasTabCapacity(reservedTabs))
      this.closeIdleFinishedTabs({ keepActive: false });
    return this.hasTabCapacity(reservedTabs);
  }

  private hasTabCapacity(reservedTabs = 0): boolean {
    return (
      this.openTabCount() + reservedTabs < MAX_TOTAL_TABS &&
      this.workingTabCount() + reservedTabs < MAX_TABS
    );
  }

  private reportTabLimit(): void {
    if (this.openTabCount() >= MAX_TOTAL_TABS)
      reportSelfLimitHit({
        limit: "browser_total_tabs",
        kind: "concurrency",
        value: MAX_TOTAL_TABS,
        where: "desktop/EmbeddedBrowser/hasTabCapacity",
      });
    if (this.workingTabCount() >= MAX_TABS)
      reportSelfLimitHit({
        limit: "browser_working_tabs",
        kind: "concurrency",
        value: MAX_TABS,
        where: "desktop/EmbeddedBrowser/hasTabCapacity",
      });
  }

  assertAutomationSafe(): void {
    // ADR 0079: normal site service workers do not prevent automation.
  }

  private createPage(
    url: string,
    openerId?: string,
    popupOptions?: BrowserWindowConstructorOptions,
    beforeAnnounce?: (id: string) => void,
    fixedId?: string,
    selectOnCreate = true,
    deferred?: {
      destination?: string;
      announce?: () => void;
      finish?: () => void;
    },
  ): BrowserPage {
    if (this.closing)
      throw new Error(
        "The browser is closing. Open it again when it has finished.",
      );
    if (!this.window || this.window.isDestroyed())
      throw new Error("The app window is not available.");
    if (!this.hasTabCapacity()) {
      this.reportTabLimit();
      throw new Error("The browser is full. Close an unused tab to continue.");
    }
    this.clearIdleAutomationCloseTimer();
    const destination = normalizeBrowserNavigation(url);
    const view = new WebContentsView({
      ...popupOptions,
      webPreferences: {
        ...popupOptions?.webPreferences,
        session: this.getSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: true,
        spellcheck: true,
        // A job page's alert, confirm or prompt never opens a Windows box;
        // what it said is shown in the app's own banner below.
        disableDialogs: true,
        navigateOnDragDrop: false,
      },
    });
    const page: BrowserPage = {
      id: fixedId && !this.pageMap.has(fixedId) ? fixedId : randomUUID(),
      contents: view.webContents,
      view,
      createdAt: Date.now(),
      host: null,
      ...(openerId ? { openerId } : {}),
    };
    this.pageMap.set(page.id, page);
    // Let navigation and CDP initialization finish before freezing a new
    // about:blank target; freezing it here can strand context.newPage().
    void this.noteAutomationCommand(page.id, false);
    beforeAnnounce?.(page.id);
    this.closed = false;
    const selected = this.activeTabId
      ? this.pageMap.get(this.activeTabId)
      : undefined;
    const replacesPlaceholder =
      selected?.id === this.automationPlaceholderTabId &&
      (selected.contents.getURL() === "about:blank" ||
        selected.contents.getURL() === "") &&
      !this.heldTabs.has(selected.id) &&
      !this.parkedTabs.has(selected.id) &&
      !this.personTabs.has(selected.id) &&
      ![...this.operationClaims.values()].some((claim) =>
        claim.tabs.has(selected.id),
      );
    // Show the first useful page, then keep the person's selected tab stable
    // while other application pages open in the background.
    if (selectOnCreate || !this.activeTabId || replacesPlaceholder)
      this.activeTabId = page.id;
    const update = () => {
      if (!page.contents.isDestroyed()) {
        this.syncTabLifecycle(page);
        if (
          this.presentation === "minimized" ||
          page.id !== this.activeTabId
        ) {
          this.scheduleCoalescedEmit();
        } else {
          this.emit();
        }
      }
    };
    page.contents.on("did-start-loading", update);
    page.contents.on("did-stop-loading", () => {
      update();
      this.schedulePreparedFormSyncForTab(page.id);
    });
    // Observe the person's final control without cancelling it or granting
    // page scripts access to any app command. The native input ledger excludes
    // automation; this message can only create a dismissible recording hint.
    const submitNoticeToken = `nestor-unbound-send-${randomUUID()}`;
    const boundSendToken = `nestor-bound-send-${randomUUID()}`;
    const boundSendFrames = new Map<
      string,
      { frameTreeNodeId: number; origin: string }
    >();
    const pageMessageRecorderScript = `(${installPageMessageRecorderInPage.toString()})();`;
    const installFrameObservers = () => {
      if (page.contents.isDestroyed()) return;
      const isPreparedTab = [...this.preparedForms.keys()].some((owner) =>
        this.ownedTabs.get(owner)?.has(page.id),
      );
      for (const frame of page.contents.mainFrame.framesInSubtree) {
        // Electron can attribute a child console notice to the main frame.
        // Bind a separate document token while installing in the native frame.
        let context: { frameTreeNodeId: number; origin: string } | null = null;
        try {
          context = {
            frameTreeNodeId: frame.frameTreeNodeId,
            origin: new URL(frame.url).origin,
          };
        } catch {
          context = null;
        }
        if (!context) {
          void frame
            .executeJavaScript(pageMessageRecorderScript)
            .catch(() => undefined);
          continue;
        }
        const token = `${boundSendToken}:${randomUUID()}:`;
        boundSendFrames.set(token, context);
        const frameContext = context;
        void frame
          .executeJavaScript(
            pageMessageRecorderScript +
              (isPreparedTab
                ? "window.__nestorNativePreparedApplication = true;"
                : "") +
              sendObserverSource(submitNoticeToken, token) +
              ";window.__nestorNativePersonSubmissionObserver",
          )
          .then((installed: unknown) => {
            if (
              typeof installed === "string" &&
              installed.startsWith(boundSendToken)
            )
              boundSendFrames.set(installed, frameContext);
            if (installed !== token) boundSendFrames.delete(token);
            if (boundSendFrames.size > 512) {
              const oldest = boundSendFrames.keys().next().value;
              if (oldest) boundSendFrames.delete(oldest);
            }
          })
          .catch(() => undefined);
      }
    };
    page.contents.on("dom-ready", installFrameObservers);
    page.contents.on("did-frame-finish-load", installFrameObservers);
    page.contents.on("console-message", (details) => {
      if (forwardPageSelfLimitHit(details.message)) return;
      if (details.message === submitNoticeToken) this.noteUnboundSend(page.id);
      else if (details.message.startsWith(boundSendToken)) {
        try {
          const payloadAt = details.message.indexOf("{");
          const frame = boundSendFrames.get(
            details.message.slice(0, payloadAt),
          );
          if (!frame) return;
          const payload = parseSendObserverNotice(
            details.message.slice(payloadAt),
          );
          if (!payload) return;
          this.noteBoundSend(page.id, {
            confirmationBefore: payload.confirmationBefore,
            ...frame,
          });
        } catch {
          /* An unreadable page notice supplies no send evidence. */
        }
      } else if (details.message.startsWith(PAGE_MESSAGE_CONSOLE_PREFIX))
        this.notePageMessage(
          page.id,
          details.message.slice(PAGE_MESSAGE_CONSOLE_PREFIX.length),
        );
    });
    page.contents.on("page-title-updated", update);
    // The site's own icon, for its tab and wherever the app lists the site:
    // only from the page's own origin, cached in main (site-icon-cache.ts).
    page.contents.on("page-favicon-updated", (_event, favicons) => {
      if (page.contents.isDestroyed()) return;
      const pageUrl = page.contents.getURL();
      const browserSession = this.getSession();
      void getSiteIconCache()
        .then((cache) =>
          refreshSiteIcon(cache, pageUrl, favicons, (url, init) =>
            browserSession.fetch(url, init),
          ),
        )
        .catch(() => undefined);
    });
    page.contents.on("did-navigate", (_event, url) => {
      this.passwordManager?.navigation(page.id, url);
      update();
    });
    page.contents.on("did-navigate-in-page", () => {
      update();
      this.schedulePreparedFormSyncForTab(page.id);
    });
    page.contents.on("will-navigate", (event, target) => {
      if (!isBrowserNavigationAllowed(target)) event.preventDefault();
    });
    page.contents.on("will-redirect", (event, target) => {
      if (!isBrowserNavigationAllowed(target)) event.preventDefault();
    });
    page.contents.on("will-frame-navigate", (event) => {
      if (
        event.url &&
        !isBrowserNavigationAllowed(event.url) &&
        event.url !== "about:srcdoc"
      )
        event.preventDefault();
    });
    page.contents.on(
      "did-fail-load",
      (_event, code, _description, _url, isMainFrame) => {
        if (isMainFrame && code !== -3 && !this.closing) {
          this.requestAttention(
            {
              kind: "error",
              pageUnavailable: true,
              title: "This page couldn’t load",
              detail:
                "Check your connection or try reloading. You can enter another website above.",
            },
            page.id,
          );
        }
      },
    );
    page.contents.on("render-process-gone", () => {
      if (!this.closing)
        this.requestAttention(
          {
            kind: "error",
            pageUnavailable: true,
            title: "This browser tab stopped",
            detail:
              "Reload the page to continue. Your saved sign-ins are still kept.",
          },
          page.id,
        );
    });
    // Agent input arrives over CDP and never moves the pointer. Pages also
    // take native focus on their own (a script focusing a field, a new tab),
    // so focus with the pointer merely resting over the view is not the user:
    // watching an application fill in must never end it. Only a real click or
    // keypress on the page is the user stepping in.
    // Then the agent stops and their input lands, without a control button.
    page.contents.on("input-event", (_event, input) => {
      if (input.type === "mouseDown") this.handleUserInput(page.id, "pointer");
    });
    page.contents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      const mainContents = this.window?.webContents;
      if (
        mainContents &&
        !mainContents.isDestroyed() &&
        routeMainWindowZoomShortcut(event, input, mainContents)
      ) {
        this.layout();
        return;
      }
      // Native input-event reports rawKeyDown; before-input-event supplies
      // the same key code that was recorded before an automation dispatch.
      this.handleUserInput(page.id, "key", {
        code: input.code,
        key: input.key,
      });
      const mod = process.platform === "darwin" ? input.meta : input.control;
      if (input.key === "Escape" && !input.isComposing) {
        event.preventDefault();
        this.setPresentation("minimized");
        this.layout();
        this.emit();
      }
      if (mod && input.key.toLowerCase() === "w") {
        event.preventDefault();
        void this.command({ type: "close_tab", tabId: page.id });
      }
      if (mod && input.key.toLowerCase() === "l") {
        event.preventDefault();
        this.window?.webContents.focus();
        this.window?.webContents.send("browser:focus-address");
      }
    });
    // Return a WebContentsView directly: popups remain in this window and session.
    // No app-level CDP auto-attach pauses Electron's synchronous createWindow path.
    page.contents.setWindowOpenHandler((details) => {
      if (
        !this.closing &&
        isBrowserNavigationAllowed(details.url) &&
        !this.hasTabCapacity()
      )
        this.reportTabLimit();
      if (
        !isBrowserNavigationAllowed(details.url) ||
        !this.hasTabCapacity() ||
        this.closing
      )
        return { action: "deny" };
      return {
        action: "allow",
        createWindow: (options) => {
          const popup = this.createPage("about:blank", page.id, options);
          // A sign-in popup may open after the discovery run has returned.
          if (this.parkedFlowTabs().has(popup.id))
            this.finishedTabs.add(popup.id);
          for (const claim of this.operationClaims.values())
            if (claim.tabs.has(page.id)) claim.tabs.add(popup.id);
          for (const tabs of this.ownedTabs.values())
            if (tabs.has(page.id)) tabs.add(popup.id);
          return popup.contents;
        },
      };
    });
    page.contents.once("destroyed", () => {
      this.closingTabs.delete(page.id);
      boundSendFrames.clear();
      this.passwordManager?.forget(page.id);
      const idleTimer = this.automationIdleTimers.get(page.id);
      if (idleTimer) clearTimeout(idleTimer);
      this.automationIdleTimers.delete(page.id);
      this.automationIdleUntil.delete(page.id);
      this.clearFocusReleaseTimer(page.id);
      this.focusEmulationDesired.delete(page.id);
      this.automationCommands.delete(page.id);
      this.focusedAutomationCommands.delete(page.id);
      this.focusEmulationSync.delete(page.id);
      this.pageKnownActive.delete(page.id);
      this.pageLifecycleEpoch.delete(page.id);
      this.tabLifecycle.forget(page.contents.id);
      this.applicationTabLabels.delete(page.id);
      this.applicationHandoffs.delete(page.id);
      this.tabAttentions.delete(page.id);
      if (this.attentionTabId === page.id) {
        this.attention = null;
        this.attentionTabId = null;
      }
      if (this.unboundSendNotice?.tabId === page.id)
        this.unboundSendNotice = null;
      const wasActive = this.activeTabId === page.id;
      const hadVisibleTab = !this.isBackstageOnlyState();
      this.removePage(page.id);
      this.finishedTabs.delete(page.id);
      this.releasedOwnedTabs.delete(page.id);
      let preparedFormBecameSingleTab = false;
      for (const [owner, tabs] of this.ownedTabs) {
        const deleted = tabs.delete(page.id);
        if (tabs.size === 0) {
          this.clearPreparedFormSyncTimer(owner);
          this.ownedTabs.delete(owner);
          this.preparedForms.delete(owner);
          this.preparedFormMarkedAt.delete(owner);
          this.questionOnlyForms.delete(owner);
          this.applicationTabsClosed?.(owner);
        } else if (
          deleted &&
          tabs.size === 1 &&
          this.preparedForms.has(owner)
        ) {
          preparedFormBecameSingleTab = true;
        }
      }
      this.agentPresses.forget(page.id);
      this.personInputTabs.delete(page.id);
      this.personInputAt.delete(page.id);
      this.personSendPressedAt.delete(page.id);
      this.personSendContext.delete(page.id);
      const wasParked = this.parkedTabs.delete(page.id);
      this.heldTabs.delete(page.id);
      this.personTabs.delete(page.id);
      this.lentTabs.delete(page.id);
      for (const claim of this.operationClaims.values())
        claim.tabs.delete(page.id);
      if (this.sentTabs.delete(page.id) && this.sentTabs.size === 0) {
        const left = [...this.pageMap.values()].some(
          (other) => !other.contents.isDestroyed(),
        );
        if (!left) this.setPresentation("minimized");
      }
      if (wasParked && !this.closing)
        this.closeIdleFinishedTabs({ keepActive: true });
      if (page.host && !page.host.isDestroyed()) {
        try {
          page.host.contentView.removeChildView(view);
        } catch {
          /* Native view or host may already be torn down. */
        }
      }
      page.host = null;
      if (
        !this.closing &&
        ((this.memoryCleanupWaitingForCapacity && this.hasTabCapacity()) ||
          (preparedFormBecameSingleTab &&
            this.waitingFormsBeyond(
              this.operations.size === 0
                ? this.liveWaitingLimit
                : this.liveWaitingLimit + this.activeWaitingHeadroom(),
            ).size > 0))
      ) {
        this.memoryCleanupWaitingForCapacity = false;
        void this.runReduceWaitingFormMemory(false, {
          deferExcessWhileActive: true,
        }).catch(() => undefined);
      }
      this.scheduleIdleAutomationClose();
      const presentationChanged =
        hadVisibleTab && this.isBackstageOnlyState();
      if (wasActive && hadVisibleTab && !this.isBackstageOnlyState()) {
        this.layout();
      }
      if (!this.closing) {
        if (
          !presentationChanged &&
          (this.presentation === "minimized" ||
            (!wasActive && this.operations.size > 0))
        ) {
          this.scheduleCoalescedEmit();
        } else {
          this.emit();
        }
      }
    });
    if (this.isBackstageOnlyState() || page.id !== this.activeTabId) {
      this.placeBackgroundPage(page);
    } else {
      this.layout();
    }
    const announce = () => {
      if (page.contents.isDestroyed()) return;
      for (const listener of this.pageListeners) listener(page);
    };
    const finish = () => {
      if (page.contents.isDestroyed()) return;
      if (replacesPlaceholder && selected) {
        this.automationPlaceholderTabId = null;
        this.closePage(selected.id, { scheduleIdleClose: false });
      }
      if (this.presentation === "minimized" || page.id !== this.activeTabId) {
        this.scheduleCoalescedEmit();
      } else {
        this.emit();
      }
      if (!openerId) {
        void page.contents.loadURL(destination).catch(() => undefined);
      }
    };
    if (deferred) {
      deferred.destination = destination;
      deferred.announce = announce;
      deferred.finish = finish;
      return page;
    }
    // Attaching Debugger inside Electron's synchronous popup factory deadlocks
    // the opener. Wait until createWindow has returned before attaching a popup.
    if (openerId) setImmediate(announce);
    else announce();
    finish();
    return page;
  }

  /**
   * Serialize and stagger backstage automation tab creation across event-loop
   * turns so concurrent Search/Apply startup never piles multiple
   * WebContentsView allocations, addChildView calls, initial loads, and CDP
   * attachments into one blocking main-process tick. User-initiated tabs call
   * `createPage()` directly and stay instant.
   */
  private createAutomationPage(
    url: string,
    generation: number,
  ): Promise<BrowserPage> {
    const ensureOpen = () => {
      if (this.closing)
        throw new Error(
          "The browser is closing. Open it again when it has finished.",
        );
      if (generation !== this.connectionGeneration)
        throw new Error("Browser activity was stopped while opening a page.");
    };
    return this.automationPageStagger.enqueue({
      ensureOpen,
      isStillValid: (page) =>
        !this.closing &&
        generation === this.connectionGeneration &&
        !page.contents.isDestroyed(),
      create: (deferred: DeferredPagePhases) =>
        this.createPage(
          url,
          undefined,
          undefined,
          undefined,
          undefined,
          false,
          deferred,
        ),
      cleanupOnAbort: (page) => {
        if (!page.contents.isDestroyed()) {
          this.closePage(page.id, { scheduleIdleClose: false });
        }
      },
    });
  }

  private removePage(id: string): void {
    const openerId = this.pageMap.get(id)?.openerId;
    const notice = this.parkedTabs.get(id);
    // An OAuth popup may close itself after redirecting the discovery page.
    // Carry the task back to its own retained opener before idle cleanup.
    if (
      notice?.handoff?.source &&
      openerId &&
      this.finishedTabs.has(openerId) &&
      !this.parkedTabs.has(openerId) &&
      !this.isApplicationTab(openerId) &&
      !this.personTabs.has(openerId)
    )
      this.parkedTabs.set(openerId, notice);
    this.pageMap.delete(id);
    // A reopened Needs you tab can reuse the old id. It did not open these popups.
    for (const page of this.pageMap.values())
      if (page.openerId === id) delete page.openerId;
    if (this.activeTabId !== id) return;

    // A sign-in popup returns to its own form, even if another job opened later.
    const opener = openerId && this.pageMap.get(openerId);
    this.activeTabId =
      opener && !this.closingTabs.has(opener.id) && !opener.contents.isDestroyed()
        ? opener.id
        : ([...this.pageMap.values()].findLast(
            (page) =>
              !this.closingTabs.has(page.id) && !page.contents.isDestroyed(),
          )?.id ?? null);
  }

  private selectPage(id: string): void {
    if (!this.pageMap.has(id) || this.closingTabs.has(id)) return;
    const previousTabId = this.activeTabId;
    this.activeTabId = id;
    if (this.viewport?.visible)
      this.closeIdleFinishedTabs({ keepActive: true });
    // Opening a waiting form makes it one of the most recent, kept live,
    // including a question-only form the person chose to look at.
    for (const [owner, tabs] of this.ownedTabs)
      if (tabs.has(id) && this.preparedForms.has(owner)) {
        this.preparedForms.set(owner, this.nextPreparedFormOrder());
        this.questionOnlyForms.delete(owner);
      }
    this.layout();
    this.emit();
    if (previousTabId && previousTabId !== id)
      void this.flushPreparedFormsForTab(previousTabId);
  }
  private closePage(
    id: string,
    options?: { scheduleIdleClose?: boolean },
  ): void {
    const page = this.pageMap.get(id);
    if (!page || this.closingTabs.has(id) || page.contents.isDestroyed()) {
      this.closingTabs.delete(id);
      return;
    }
    this.closingTabs.add(id);
    const idleTimer = this.automationIdleTimers.get(id);
    if (idleTimer) {
      clearTimeout(idleTimer);
      this.automationIdleTimers.delete(id);
    }
    this.automationIdleUntil.delete(id);
    this.clearFocusReleaseTimer(id);
    this.focusEmulationDesired.delete(id);
    this.automationCommands.delete(id);
    this.focusedAutomationCommands.delete(id);
    this.pageKnownActive.delete(id);
    this.pageLifecycleEpoch.delete(id);
    this.tabLifecycle.forget(page.contents.id);
    this.applicationHandoffs.delete(id);
    this.tabAttentions.delete(id);
    if (this.attentionTabId === id) {
      this.attention = null;
      this.attentionTabId = null;
    }
    if (this.unboundSendNotice?.tabId === id) this.unboundSendNotice = null;
    if (page.host) {
      const host = page.host;
      page.host = null;
      if (!host.isDestroyed()) {
        try {
          page.view?.setVisible?.(false);
        } catch {
          /* Native view may already be torn down. */
        }
        page.lastVisible = false;
        try {
          host.contentView.removeChildView(page.view);
        } catch {
          /* Native view or host may already be torn down. */
        }
      }
    }
    try {
      page.contents.stop?.();
    } catch {
      /* Best-effort stop before close. */
    }
    try {
      page.contents.endFrameSubscription?.();
    } catch {
      /* Best-effort frame subscription teardown before close. */
    }
    if (page.contents.debugger?.isAttached?.()) {
      try {
        page.contents.debugger.detach();
      } catch {
        /* Best-effort detach before close. */
      }
    }
    try {
      page.contents.close({ waitForBeforeUnload: false });
    } catch {
      /* Contents may already have been destroyed natively. */
    }
    if (options?.scheduleIdleClose !== false) {
      this.scheduleIdleAutomationClose();
    }
  }

  /**
   * Automation asked to close a tab. A tab the person holds or a parked tab
   * is never closed under them: it is taken away from automation instead,
   * which is all the run needed.
   */
  private closePageForAutomation(id: string): void {
    if (
      this.heldTabs.has(id) ||
      this.parkedFlowTabs().has(id) ||
      this.personTabs.has(id)
    ) {
      this.bridge?.releasePage(id);
      return;
    }
    this.closePage(id);
  }

  /**
   * Close one workflow handoff tab without taking control or aborting any
   * automation that owns another tab in the shared browser host.
   */
  closeParkedTab(id: string): void {
    // The next attempt may already have adopted the solved page.
    if (!this.parkedTabs.has(id)) return;
    if (this.parkedTabs.get(id)?.handoff?.source) {
      // A terminal release must not move a solved popup's task back to its
      // opener. Release the associated finished pages even after user input.
      this.parkedTabs.set(id, null);
      const otherFlows = this.parkedFlowTabs(
        [...this.parkedTabs.keys()].filter((other) => other !== id),
      );
      for (const related of this.parkedFlowTabs([id])) {
        if (
          related !== id &&
          this.finishedTabs.has(related) &&
          !otherFlows.has(related) &&
          !this.isApplicationTab(related) &&
          !this.personTabs.has(related) &&
          !this.heldTabs.has(related) &&
          !this.lentTabs.has(related) &&
          ![...this.operationClaims.values()].some((claim) =>
            claim.tabs.has(related),
          )
        )
          this.closePage(related);
      }
    }
    this.closePage(id);
  }

  /**
   * A still of the active page for the renderer to show while its own chrome
   * (a menu, the import picker) needs to sit where the native view paints.
   */
  async captureActivePage(): Promise<DesktopBrowserSnapshot> {
    const page = this.activeTabId
      ? this.pageMap.get(this.activeTabId)
      : undefined;
    if (
      !page ||
      page.contents.isDestroyed() ||
      page.contents.getURL() === "about:blank" ||
      isVerificationMailboxUrl(page.contents.getURL()) ||
      !this.viewport?.visible
    )
      return { dataUrl: null };
    try {
      await this.noteAutomationCommand(page.id, true, false);
      const url = page.contents.getURL();
      if (await snapshotIsPrivate(page.contents)) return { dataUrl: null };
      const image = await page.contents.capturePage();
      if (
        image.isEmpty() ||
        (await snapshotIsPrivate(page.contents)) ||
        page.contents.getURL() !== url ||
        this.activeTabId !== page.id
      )
        return { dataUrl: null };
      return {
        dataUrl: `data:image/jpeg;base64,${image.toJPEG(82).toString("base64")}`,
      };
    } catch {
      return { dataUrl: null };
    } finally {
      await this.noteAutomationCommand(page.id, false, false);
      this.syncTabLifecycle(page);
    }
  }

  setViewport(viewport: DesktopBrowserViewport): void {
    this.viewport = this.presentation === "minimized" ? null : viewport;
    if (this.presentation !== "minimized" && this.viewport?.visible) {
      this.clearIdleAutomationCloseTimer();
    }
    this.layout();
  }

  private setPresentation(
    presentation: DesktopBrowserState["presentation"],
  ): void {
    if (presentation === this.presentation) return;
    this.presentation = presentation;
    this.viewport = null;
    if (presentation === "minimized" && !this.closing) {
      this.closeIdleFinishedTabs({ keepActive: false });
      this.scheduleIdleAutomationClose();
    } else if (presentation !== "minimized") {
      this.clearIdleAutomationCloseTimer();
    }
  }

  private layout(): void {
    const window = this.window;
    if (!window || window.isDestroyed()) return;
    const [windowWidth = 0, windowHeight = 0] = window.getContentSize();
    const bounds = this.viewport
      ? resolvePanelPageBounds({
          viewport: this.viewport,
          zoom: window.webContents.getZoomFactor(),
          windowWidth,
          windowHeight,
        })
      : null;
    if (bounds && isUsableViewRect(bounds)) this.lastUsableViewport = bounds;
    const isMac = process.platform === "darwin";
    const isWin = process.platform === "win32";
    const useBackstage = isMac || isWin;
    // Keep hidden/background tabs in the non-focusable backstage window on
    // both macOS and Windows so page focus, navigation, or attaching/detaching
    // background Search/Apply WebContentsViews never touches the main HWND
    // (preventing both macOS/Windows foreground-steal when unfocused and
    // Windows WM_CANCELMODE dismissing open native <select> popups while
    // focused). `window.on("focus")` re-runs layout() to restore a visible
    // drawer tab when the user returns to Nestor.
    this.backstageUntilFocus = useBackstage && !window.isFocused();
    const visibleBounds =
      !this.closed &&
      !this.closing &&
      this.viewport?.visible &&
      !this.backstageUntilFocus
        ? bounds
        : null;
    const visiblePage =
      visibleBounds && this.activeTabId && !this.closingTabs.has(this.activeTabId)
        ? this.pageMap.get(this.activeTabId)
        : undefined;
    const { width, height } = this.lastUsableViewport;
    const backgroundBounds = { x: 0, y: 0, width, height };
    let backstage: BaseWindow | undefined;
    for (const page of this.pageMap.values()) {
      if (this.closingTabs.has(page.id) || page.contents.isDestroyed()) continue;
      if (page !== visiblePage) {
        // Keep the existing main-window host elsewhere so background pages
        // retain their capture surface even when their native views are hidden.
        if (useBackstage) backstage ??= this.getBackstage(backgroundBounds);
        this.placePage(
          page,
          backstage ?? window,
          backgroundBounds,
          useBackstage,
        );
      }
      this.syncTabLifecycle(page);
    }
    // Hide the previous view before showing the selected one.
    if (
      visiblePage &&
      visibleBounds &&
      !this.closingTabs.has(visiblePage.id) &&
      !visiblePage.contents.isDestroyed()
    )
      this.placePage(visiblePage, window, visibleBounds, true);
  }

  private disconnectAutomation(): void {
    this.connectionGeneration += 1;
    this.automationPageStagger.cancelPending();
    this.bridge?.close();
    this.bridge = null;
    this.connection = null;
  }
  private abortOperations(message: string): void {
    for (const controller of this.operations.keys())
      controller.abort(new DOMException(message, "AbortError"));
    this.disconnectAutomation();
  }

  private describeOperations(): Array<{ id: string; tabIds: string[] }> {
    return [...this.operations.keys()].map((controller) => {
      const claim = this.operationClaims.get(controller);
      return { id: claim?.id ?? "", tabIds: claim ? [...claim.tabs] : [] };
    });
  }

  /**
   * The person stepped into one tab. Exactly the runs working there stop,
   * the tab stays open and is taken away from automation until it is handed
   * back, and every other run keeps its tabs and its connection.
   */
  /**
   * A tab handed to the person is theirs to finish: the prepare-only guard a
   * run left in the page must not cancel their own "Save and continue" or
   * send (ADR 0024, ADR 0033). The run is detached from the tab, so the guard
   * is opened here, in every frame (an embedded ATS form has its own).
   */
  private openTabForPerson(tabId: string): void {
    const page = this.pageMap.get(tabId);
    if (!page || page.contents.isDestroyed()) return;
    for (const frame of page.contents.mainFrame.framesInSubtree) {
      void frame
        .executeJavaScript(OPEN_PREPARE_ONLY_GUARD_FOR_PERSON)
        .catch(() => undefined);
    }
  }

  private async closeTabForAutomation(
    tabId: string,
    preserveSendEvidence = false,
  ): Promise<void> {
    const page = this.pageMap.get(tabId);
    if (!page || page.contents.isDestroyed()) return;
    await Promise.all(
      page.contents.mainFrame.framesInSubtree.map((frame) =>
        frame
          .executeJavaScript(
            `(() => {
              const state = window.__nestorPrepareOnlyMutationGuardV1;
              if (state) {
                state.finalActionAllowed = false;
                state.authorizedFormActionWindow = null;
              }
            })()`,
          )
          .catch(() => undefined),
      ),
    );
    // Keep native input attribution until the guard has actually closed.
    // A press arriving during getOpenBrowser or this await must survive.
    if (preserveSendEvidence) return;
    this.personInputTabs.delete(tabId);
    this.personInputAt.delete(tabId);
    this.personSendPressedAt.delete(tabId);
    this.personSendContext.delete(tabId);
  }

  private takeTab(
    tabId: string,
    operationIds: readonly string[],
    message = STEPPED_IN_ABORT_MESSAGE,
  ): void {
    this.clearIdleAutomationCloseTimer();
    const stopping = [...this.operationClaims.entries()].filter(([, claim]) =>
      operationIds.includes(claim.id),
    );
    const owners = stopping
      .map(([, claim]) => claim.owner)
      .filter((owner): owner is string => Boolean(owner));
    this.heldTabs.set(tabId, [...(this.heldTabs.get(tabId) ?? []), ...owners]);
    this.clearFocusReleaseTimer(tabId);
    this.focusEmulationDesired.delete(tabId);
    // Release before aborting: a stopped run closes its page on the way out,
    // and that close must find the page already gone from automation.
    this.bridge?.releasePage(tabId);
    this.openTabForPerson(tabId);
    for (const [controller] of stopping)
      controller.abort(new DOMException(message, "AbortError"));
    this.emit();
  }

  /**
   * Lends one tab to the assistant (ADR 0038). A tab another run is working
   * in is refused; a tab the person opened becomes reachable by automation
   * for the length of the loan only.
   */
  async lendTab(tabId: string): Promise<void> {
    this.clearIdleAutomationCloseTimer();
    const page = this.pageMap.get(tabId);
    if (!page || page.contents.isDestroyed())
      throw new Error("That browser tab is closed.");
    if (this.lentTabs.has(tabId))
      throw new Error(
        "The assistant is already working in this tab. Wait for the turn to finish.",
      );
    const busy = [...this.operationClaims.values()].some(
      (claim) =>
        claim.tabs.has(tabId) && !(claim.owner ?? "").startsWith("assistant:"),
    );
    if (busy)
      throw new Error(
        "A search or an application is working in that tab. Use another tab or wait for it to finish.",
      );
    await this.closeTabForAutomation(tabId);
    this.lentTabs.add(tabId);
    if (this.bridge) await this.bridge.reclaimPage(page);
  }

  /** Ends a loan; a tab that belongs to the person leaves automation again. */
  endLoan(tabId: string): void {
    if (!this.lentTabs.delete(tabId)) return;
    if (
      this.heldTabs.has(tabId) ||
      this.parkedTabs.has(tabId) ||
      this.personTabs.has(tabId)
    ) {
      this.bridge?.releasePage(tabId);
      this.openTabForPerson(tabId);
    }
  }

  getApplicationTabIds(owner: string): string[] {
    return [...(this.ownedTabs.get(owner) ?? [])].filter((id) => {
      const page = this.pageMap.get(id);
      return page && !page.contents.isDestroyed();
    });
  }

  isApplicationTab(tabId: string): boolean {
    return [...this.ownedTabs].some(
      ([owner, tabs]) =>
        /^application_\d+_attempt_\d+$/u.test(owner) && tabs.has(tabId),
    );
  }

  isApplicationPageLent(owner: string): boolean {
    return [...(this.ownedTabs.get(owner) ?? [])].some((tabId) =>
      this.lentTabs.has(tabId),
    );
  }

  isTabLent(tabId: string): boolean {
    return this.lentTabs.has(tabId);
  }

  /** Stops the assistant work in a lent tab and ends the loan. */
  revokeLoan(tabId: string, reason: string): void {
    for (const [controller, claim] of this.operationClaims) {
      if (claim.tabs.has(tabId) && (claim.owner ?? "").startsWith("assistant:"))
        controller.abort(new DOMException(reason, "AbortError"));
    }
    this.endLoan(tabId);
    this.emit();
  }

  /** Which tab an automation page is, told by the connection itself. */
  async identifyAutomationPage(page: {
    evaluate: (
      fn: (token: string) => string,
      token: string,
    ) => Promise<unknown>;
  }): Promise<string | null> {
    const bridge = this.bridge;
    if (!bridge) return null;
    const token = `nestor-identify-${randomUUID()}`;
    const landed = bridge.waitForToken(token, 3_000);
    void page.evaluate((value) => value, token).catch(() => undefined);
    return landed;
  }

  private readonly automationPageTabIds = new WeakMap<
    Page,
    Promise<string | null>
  >();

  private lookupAutomationPageTabId(page: Page): Promise<string | null> {
    let identity = this.automationPageTabIds.get(page);
    if (!identity) {
      const lookup = this.identifyAutomationPage(page)
        .catch(() => null)
        .then((id) => {
          if (id === null && this.automationPageTabIds.get(page) === lookup)
            this.automationPageTabIds.delete(page);
          return id;
        });
      identity = lookup;
      this.automationPageTabIds.set(page, lookup);
    }
    return identity;
  }

  /** Read-only native capture of the exact Playwright-owned tab. No animation-frame or focus wait. */
  async capturePageForTrace(
    automationPage: Page,
    input: {
      masks: { x: number; y: number; width: number; height: number }[];
      viewport: { width: number; height: number };
      clip?: { x: number; y: number; width: number; height: number };
    },
  ): Promise<Uint8Array> {
    const id = await this.lookupAutomationPageTabId(automationPage);
    const page = id ? this.pageMap.get(id) : null;
    if (!page || page.contents.isDestroyed())
      throw new Error("The traced application tab is unavailable.");
    let image = await page.contents.capturePage(undefined, {
      stayHidden: true,
    });
    if (image.isEmpty())
      throw new Error("The traced application tab produced no image.");
    if (input.masks.length) {
      const size = image.getSize();
      const bitmap = image.toBitmap();
      const sx = size.width / input.viewport.width,
        sy = size.height / input.viewport.height;
      for (const box of input.masks) {
        for (
          let y = Math.max(0, Math.floor(box.y * sy));
          y < Math.min(size.height, Math.ceil((box.y + box.height) * sy));
          y++
        ) {
          const left = Math.max(
            0,
            Math.min(size.width, Math.floor(box.x * sx)),
          );
          const right = Math.max(
            left,
            Math.min(size.width, Math.ceil((box.x + box.width) * sx)),
          );
          bitmap.fill(
            0,
            (y * size.width + left) * 4,
            (y * size.width + right) * 4,
          );
        }
      }
      image = nativeImage.createFromBitmap(bitmap, size);
    }
    // Return one image pixel per viewport CSS pixel, independent of display DPI.
    image = image.resize(input.viewport);
    if (input.clip) image = image.crop(input.clip);
    return image.toPNG();
  }

  async ownedApplicationPage(
    owner: string,
  ): Promise<{ page: Page | null } | null> {
    const live = [...(this.ownedTabs.get(owner) ?? [])].flatMap((id) => {
      const page = this.pageMap.get(id);
      return page && !page.contents.isDestroyed() ? [page] : [];
    });
    if (!live.length) return null;
    const ownIds = new Set(live.map((page) => page.id));
    const roots = live.filter(
      (page) => !page.openerId || !ownIds.has(page.openerId),
    );
    const root = roots.length === 1 ? roots[0] : undefined;
    if (
      !root ||
      (!this.lentTabs.has(root.id) &&
        (this.heldTabs.has(root.id) ||
          this.parkedTabs.has(root.id) ||
          this.personTabs.has(root.id)))
    )
      return { page: null };
    const deadline = Date.now() + 5_000;
    const withinDeadline = async <T>(work: Promise<T>): Promise<T | null> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          work,
          new Promise<null>((resolve) => {
            timer = setTimeout(
              () => resolve(null),
              Math.max(0, deadline - Date.now()),
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const browser = await withinDeadline(this.getOpenBrowser());
    if (!browser) return { page: null };
    do {
      if (
        !this.ownedTabs.get(owner)?.has(root.id) ||
        root.contents.isDestroyed()
      )
        return { page: null };
      if (
        !this.lentTabs.has(root.id) &&
        (this.heldTabs.has(root.id) ||
          this.parkedTabs.has(root.id) ||
          this.personTabs.has(root.id))
      )
        return { page: null };
      const candidates = browser
        .contexts()
        .flatMap((context) => context.pages())
        .filter((page) => !page.isClosed());
      const page = await withinDeadline(
        new Promise<Page | null>((resolve) => {
          if (!candidates.length) {
            resolve(null);
            return;
          }
          let remaining = candidates.length;
          let settled = false;
          for (const candidate of candidates) {
            void this.lookupAutomationPageTabId(candidate).then((id) => {
              if (settled) return;
              if (id === root.id) {
                settled = true;
                resolve(candidate);
                return;
              }
              remaining -= 1;
              if (remaining === 0) {
                settled = true;
                resolve(null);
              }
            });
          }
        }),
      );
      if (page && !page.isClosed()) return { page };
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(50, Math.max(0, deadline - Date.now()))),
      );
    } while (Date.now() < deadline);
    return { page: null };
  }

  async getOpenBrowser(): Promise<Browser | null> {
    if (this.pageMap.size === 0 || this.closing) return null;
    return this.connectInternal(true);
  }

  async connect(): Promise<Browser> {
    this.clearIdleAutomationCloseTimer();
    while (this.closePromise && !this.activityPaused && !this.closedByPerson)
      await this.closePromise;
    return this.connectInternal(false);
  }

  /**
   * Ensures any in-flight close settles and the embedded browser's CDP bridge
   * and default browsing context are ready before startup auto-resume claims
   * an application.
   */
  async waitUntilReady(): Promise<void> {
    this.clearIdleAutomationCloseTimer();
    while (this.closePromise && !this.activityPaused && !this.closedByPerson)
      await this.closePromise;
    const browser = await this.connectInternal(false);
    if (!browser.isConnected() || browser.contexts().length === 0) {
      throw new Error("The embedded browser is not ready for automation yet.");
    }
    if (this.operations.size === 0) this.scheduleIdleAutomationClose();
  }

  private async connectInternal(observationOnly: boolean): Promise<Browser> {
    if (!observationOnly) this.clearIdleAutomationCloseTimer();
    if ((!observationOnly && this.automationRefused()) || this.closing)
      throw new Error(
        "Browser activity is paused. Resume it from the browser toolbar.",
      );
    if (this.connection) return this.connection;
    const generation = this.connectionGeneration;
    const creation = (async () => {
      if (this.pageMap.size === 0) {
        this.automationPlaceholderTabId = this.createPage("about:blank").id;
        this.automationPageStagger.noteCreated();
      }
      const bridge = new BrowserCdpBridge({
        // Tabs the person holds and parked tabs stay out of automation.
        pages: () => {
          const parked = this.parkedFlowTabs();
          return [...this.pageMap.values()].filter(
            (page) =>
              this.lentTabs.has(page.id) ||
              (!this.heldTabs.has(page.id) &&
                !parked.has(page.id) &&
                !this.personTabs.has(page.id)),
          );
        },
        createPage: (url) => this.createAutomationPage(url, generation),
        closePage: (id) => this.closePageForAutomation(id),
        selectPage: (id) => this.selectPage(id),
        onPageCreated: (listener) => {
          this.pageListeners.add(listener);
          return () => this.pageListeners.delete(listener);
        },
        userAgent: () => this.getSession().getUserAgent(),
        emulateFocus: (pageId) =>
          Boolean(
            pageId &&
              (this.focusedAutomationCommands.has(pageId) ||
                this.focusEmulationDesired.get(pageId)),
          ) && !this.automationRefused(),
        onAutomationInput: (pageId, input) => {
          if (input?.pointerDown) this.agentPresses.notePress(pageId);
          if (input?.keyDown) this.agentPresses.noteKey(pageId, input.keyDown);
        },
        onAutomationCommand: (pageId, active, needsFocus) =>
          this.noteAutomationCommandFast(pageId, active, needsFocus, true),
      });
      this.bridge = bridge;
      const transport = await bridge.start();
      // Playwright loads here, on the first automation, not with the app.
      const { chromium } = await import("playwright");
      const browser = await chromium.connectOverCDP(transport.endpoint, {
        headers: transport.headers,
        noDefaults: true,
        timeout: 15_000,
      });
      if (
        generation !== this.connectionGeneration ||
        (!observationOnly && this.automationRefused()) ||
        this.closing
      ) {
        bridge.close();
        throw new Error("Browser activity was stopped while connecting.");
      }
      browser.once("disconnected", () => {
        if (this.bridge === bridge) this.disconnectAutomation();
      });
      return browser;
    })();
    this.connection = creation;
    void creation.catch(() => {
      if (this.connection === creation) this.disconnectAutomation();
      if (this.operations.size === 0) this.scheduleIdleAutomationClose();
    });
    return creation;
  }

  async runAutomation<T>(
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
    // An idle cleanup that started first owns the session until it finishes
    // closing its connections. New work can connect as soon as it is done.
    this.clearIdleAutomationCloseTimer();
    while (this.closePromise && !this.activityPaused && !this.closedByPerson)
      await this.closePromise;
    if (this.automationRefused())
      throw new Error(
        this.closedByPerson && !this.activityPaused
          ? "You closed the Job Finder browser, so background work waits. Start the search or application again when you are ready."
          : "Browser activity is paused. Resume it from the browser toolbar.",
      );
    signal?.throwIfAborted();
    const controller = new AbortController();
    const combined = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    this.operations.set(controller, label);
    this.clearIdleAutomationCloseTimer();
    if (this.memoryCleanupIdleTimer !== null) {
      clearTimeout(this.memoryCleanupIdleTimer);
      this.memoryCleanupIdleTimer = null;
    }
    const { discoverySite } = options;
    const claim = {
      id: randomUUID(),
      owner: options.owner ?? null,
      tabs: new Set<string>(),
      ...(discoverySite &&
        [...this.parkedTabs.values()].some(
          (notice) => notice?.handoff?.checkingSourceId === discoverySite.id,
        )
        ? { checkingSite: discoverySite.label }
        : {}),
    };
    this.operationClaims.set(controller, claim);
    const pendingClaims = new Set<Promise<void>>();
    const claimPage: ClaimAutomationPage = (page) => {
      const bridge = this.bridge;
      if (!bridge || !this.operations.has(controller)) return;
      const token = `nestor-claim-${randomUUID()}`;
      const landed = bridge
        .waitForToken(token, 5_000, combined)
        .then((tabId) => {
          if (tabId && this.operations.has(controller)) {
            claim.tabs.add(tabId);
            if (claim.owner) {
              const tabs = this.ownedTabs.get(claim.owner) ?? new Set<string>();
              tabs.add(tabId);
              this.ownedTabs.set(claim.owner, tabs);
            }
            this.finishedTabs.delete(tabId);
            this.tabAttentions.delete(tabId);
            if (claim.checkingSite) this.emit();
            const claimedPage = this.pageMap.get(tabId);
            if (claimedPage)
              void this.tabLifecycle
                .setFrozen(claimedPage.contents, false)
                .catch(() => undefined);
          }
        })
        .catch(() => undefined)
        .finally(() => pendingClaims.delete(landed));
      pendingClaims.add(landed);
      void page.evaluate((value) => value, token).catch(() => undefined);
    };
    const claimedTabs: ClaimedAutomationTabs = async () => {
      await Promise.all([...pendingClaims]);
      return [...claim.tabs];
    };
    const wasClosed = this.closed;
    const hadAttention =
      this.attention !== null || this.attentionTabId !== null;
    this.attention = null;
    this.attentionTabId = null;
    this.closed = false;
    this.releasePending = false;
    this.focusApp();
    if (this.pageMap.size > 0 && (wasClosed || !this.isBackstageOnlyState())) {
      this.layout();
    }
    if (
      wasClosed ||
      hadAttention ||
      this.operations.size === 1 ||
      this.presentation !== "minimized"
    ) {
      this.emit();
    } else {
      this.scheduleCoalescedEmit();
    }
    const updateActivity = (nextLabel: string): void => {
      if (!this.operations.has(controller)) return;
      const clipped = nextLabel.slice(0, 200);
      if (this.operations.get(controller) === clipped) return;
      this.operations.set(controller, clipped);
      if (this.presentation === "minimized") {
        this.scheduleCoalescedEmit();
      } else {
        this.emit();
      }
    };
    try {
      // Focus emulation is scoped per page and command in noteAutomationCommand,
      // so starting a run must not wait on unrelated tabs (e.g. a held navigation).
      combined.throwIfAborted();
      return await work(combined, updateActivity, claimPage, claimedTabs);
    } catch (error) {
      combined.throwIfAborted();
      throw error;
    } finally {
      if (options.cleanupOnFinish) this.markFinishedTabs(await claimedTabs());
      this.operations.delete(controller);
      this.operationClaims.delete(controller);
      // Finished tabs can only close after this operation releases its claim.
      // Also retry tabs marked finished by the work before it returned.
      this.closeIdleFinishedTabs({ keepActive: true });
      this.closeReleasedOwnedTabs();
      for (const page of this.pageMap.values()) {
        this.syncTabLifecycle(page);
      }
      if (this.operations.size > 0) {
        if (
          this.openTabCount() >= MAX_TOTAL_TABS - 2 ||
          this.waitingFormsBeyond(
            this.liveWaitingLimit + this.activeWaitingHeadroom(),
          ).size > 0 ||
          (this.hasWaitingFormTabs() &&
            (this.lastMemorySampleAt === 0 ||
              Date.now() - this.lastMemorySampleAt >
                MEMORY_SAMPLE_INTERVAL_MS))
        )
          void this.runReduceWaitingFormMemory(false, {
            deferExcessWhileActive: true,
          }).catch(() => undefined);
      } else {
        const hasDiscardableQuestionOnly = [...this.questionOnlyForms].some(
          (owner) =>
            this.canDiscardPreparedForm(owner) &&
            !this.isReclaimDeferred(owner),
        );
        if (
          this.openTabCount() >= MAX_TOTAL_TABS - 2 ||
          hasDiscardableQuestionOnly
        )
          void this.runReduceWaitingFormMemory(false, {
            deferExcessWhileActive: true,
          }).catch(() => undefined);
        else if (
          this.waitingFormsBeyond(this.liveWaitingLimit).size > 0 ||
          this.hasWaitingFormTabs()
        )
          this.scheduleIdleMemoryCleanup();
        for (const id of [...this.focusReleaseTimers.keys()]) {
          void this.flushFocusRelease(id).catch(() => undefined);
        }
        void this.bridge?.syncFocusEmulation().catch(() => undefined);
        this.scheduleIdleAutomationClose();
      }
      if (this.operations.size === 0 || this.presentation !== "minimized") {
        this.emit();
      } else {
        this.scheduleCoalescedEmit();
      }
    }
  }

  async command(command: DesktopBrowserCommand): Promise<DesktopBrowserState> {
    if (command.type === "close") {
      await this.close("requested");
      return this.getState();
    }
    if (this.closing) return this.getState();
    if (command.type === "open_in_browser") {
      const page = this.activeTabId
        ? this.pageMap.get(this.activeTabId)
        : undefined;
      if (page && !page.contents.isDestroyed()) {
        // Export only the address already shown to the person, never OAuth
        // query/fragment tokens, cookies, or a prepared form's answers.
        const url = browserDisplayUrl(page.contents.getURL());
        if (url && url !== "about:blank") {
          this.takeTabByPerson(page.id, true);
          await shell.openExternal(normalizeBrowserNavigation(url));
        }
      }
      return this.getState();
    }
    if (command.type === "open") {
      this.clearIdleAutomationCloseTimer();
      this.closed = false;
      this.setPresentation("peek");
      if (command.url) {
        const requestedUrl = command.url;
        const existingPage = [...this.pageMap.values()].find(
          (page) =>
            !page.contents.isDestroyed() &&
            isSameBrowserNavigation(page.contents.getURL(), requestedUrl),
        );
        if (existingPage) this.selectPage(existingPage.id);
        else this.createPage(requestedUrl);
      }
      this.clearIdleAutomationCloseTimer();
    } else if (command.type === "minimize") {
      if (this.activeTabId)
        void this.flushPreparedFormsForTab(this.activeTabId);
      this.setPresentation("minimized");
      if (
        this.releasePending &&
        this.operations.size === 0 &&
        !this.isPausedForPerson() &&
        !this.hasRetainedPages()
      ) {
        this.layout();
        await this.close("idle");
        return this.getState();
      }
      this.scheduleIdleAutomationClose();
    } else if (command.type === "expand") {
      this.clearIdleAutomationCloseTimer();
      this.setPresentation(command.expanded ? "expanded" : "peek");
    } else if (command.type === "take_control") {
      this.clearIdleAutomationCloseTimer();
      if (this.activeTabId) this.takeTabByPerson(this.activeTabId, true);
    } else if (command.type === "resume") {
      await this.handoverPromise;
      await this.closePromise;
      await this.activityHooks?.resume();
      // A task-specific check transfers its own page when the worker claims
      // it. Leave the other forms (and their native input records) alone.
      if (command.preserveHeldTabs) {
        this.clearPersonPause();
        return this.getState();
      }
      const handedBack = [...this.heldTabs.entries()];
      this.heldTabs.clear();
      for (const [tabId] of handedBack) {
        for (const owner of this.ownersForTab(tabId))
          this.clearPreparedFormSyncTimer(owner);
        const page = this.pageMap.get(tabId);
        await this.closeTabForAutomation(tabId);
        if (page && this.bridge) await this.bridge.reclaimPage(page);
      }
      this.closedByPerson = false;
      this.attention = null;
      this.attentionTabId = null;
      for (const [tabId, attention] of this.parkedTabs)
        if (!attention?.handoff) this.parkedTabs.set(tabId, null);
      for (const [tabId, attention] of [...this.tabAttentions])
        if (!attention.handoff) this.tabAttentions.delete(tabId);
      this.focusApp();
      const owners = handedBack.flatMap(([, tabOwners]) => tabOwners);
      if (owners.length > 0 && this.activityHooks?.handback)
        void this.activityHooks.handback(owners).catch(() => undefined);
      this.scheduleIdleAutomationClose();
    } else if (command.type === "select_tab") {
      this.clearIdleAutomationCloseTimer();
      this.selectPage(command.tabId);
    } else if (command.type === "close_finished_tabs") this.closeFinishedTabs();
    else if (command.type === "new_tab") this.openPersonTab("about:blank");
    else if (command.type === "close_tab") {
      await this.flushPreparedFormsForTab(command.tabId);
      // The closed page leaves pageMap only when Electron destroys it, after
      // this returns; decide from the other tabs, so closing the last one
      // hides the panel instead of leaving the empty browser over the app.
      const othersOpen = [...this.pageMap.values()].some(
        (page) =>
          page.id !== command.tabId &&
          !this.closingTabs.has(page.id) &&
          !page.contents.isDestroyed(),
      );
      this.takeTabByPerson(command.tabId, false, true);
      this.closePage(command.tabId);
      if (!othersOpen) {
        this.setPresentation("minimized");
        await this.close("idle");
      }
    } else {
      this.clearIdleAutomationCloseTimer();
      if (this.activeTabId) this.takeTabByPerson(this.activeTabId, false);
      const page = this.activeTabId
        ? this.pageMap.get(this.activeTabId)
        : undefined;
      if (this.attentionTabId === this.activeTabId) {
        this.attention = null;
        this.attentionTabId = null;
      }
      if (
        this.activeTabId &&
        this.tabAttentions.has(this.activeTabId) &&
        !this.tabAttentions.get(this.activeTabId)?.handoff
      )
        this.tabAttentions.delete(this.activeTabId);
      if (command.type === "navigate") {
        // Typed input follows browser rules: an address opens, anything else
        // becomes a search. Agent and app navigation ("open") stays strict.
        const url = normalizeBrowserNavigation(
          resolveBrowserAddress(command.url)?.url ?? command.url,
        );
        if (!page) this.openPersonTab(url);
        else void page.contents.loadURL(url).catch(() => undefined);
      }
      if (page && !page.contents.isDestroyed()) {
        if (
          command.type === "back" &&
          page.contents.navigationHistory.canGoBack()
        )
          page.contents.navigationHistory.goBack();
        if (
          command.type === "forward" &&
          page.contents.navigationHistory.canGoForward()
        )
          page.contents.navigationHistory.goForward();
        if (command.type === "reload") page.contents.reload();
        if (command.type === "retry_verification") {
          const url = normalizeBrowserNavigation(page.contents.getURL());
          if (url !== "about:blank") {
            // Start a fresh GET rather than replaying a previous form POST,
            // preserving the session's clean Chrome identity instead of
            // reverting to Electron's raw user-agent.
            void page.contents.loadURL(url).catch(() => undefined);
          }
        }
        if (command.type === "stop") page.contents.stop();
      }
    }
    this.layout();
    this.emit();
    return this.getState();
  }

  /** A tab the person opens is theirs: no run reuses, navigates or closes it. */
  private openPersonTab(url: string): void {
    this.clearIdleAutomationCloseTimer();
    const page = this.createPage(url, undefined, undefined, (id) =>
      this.personTabs.add(id),
    );
    this.bridge?.releasePage(page.id);
  }

  /**
   * A toolbar action on one tab (navigate, reload, close, take control)
   * during automation is the person stepping into that tab: the runs working
   * there stop, as they would for a click on the page.
   */
  private takeTabByPerson(
    tabId: string,
    holdEvenIfIdle: boolean,
    claimedOnly = false,
  ): void {
    if (this.heldTabs.has(tabId) || !this.pageMap.has(tabId)) return;
    const action = getEmbeddedBrowserFocusAction({
      focusedTabId: tabId,
      operations: this.describeOperations(),
      closingTab: claimedOnly,
      parked: this.parkedTabs.has(tabId),
      held: false,
      bannerOnTab: false,
      handoverPending: false,
    });
    if (action.type === "take_tab")
      this.takeTab(
        tabId,
        action.operationIds,
        claimedOnly
          ? "Stopped because you closed the browser tab. Press Try again when you are ready."
          : STEPPED_IN_ABORT_MESSAGE,
      );
    else if (holdEvenIfIdle && !this.parkedTabs.has(tabId))
      this.takeTab(tabId, []);
  }

  /** Close from the browser menu: everything the browser runs stops. */
  private async stopEverythingForClose(): Promise<void> {
    if (this.handoverPromise) return this.handoverPromise;
    // Closing a personal browsing session (for example after signing in)
    // has no run to stop. Preserve any earlier Stop until a deliberate start.
    if (this.operations.size > 0) this.closedByPerson = true;
    this.abortOperations(
      "Stopped because you closed the Job Finder browser. Press Try again when you are ready.",
    );
    const handover = Promise.resolve().finally(() => {
      this.handoverPromise = null;
      this.emit();
    });
    this.handoverPromise = handover;
    this.emit();
    return handover;
  }

  /** The page is on screen and the pointer is over it. */
  private isPointerOverPage(page: BrowserPage): boolean {
    if (
      !this.window ||
      page.host !== this.window ||
      this.window.isDestroyed() ||
      this.presentation === "minimized" ||
      !this.viewport?.visible ||
      this.activeTabId !== page.id ||
      page.contents.isDestroyed() ||
      !page.view.getVisible() ||
      Date.now() - page.createdAt < 1500
    )
      return false;
    const content = this.window.getContentBounds();
    const bounds = page.view.getBounds();
    const cursor = screen.getCursorScreenPoint();
    return (
      cursor.x >= content.x + bounds.x &&
      cursor.x <= content.x + bounds.x + bounds.width &&
      cursor.y >= content.y + bounds.y &&
      cursor.y <= content.y + bounds.y + bounds.height
    );
  }

  /**
   * When automation starts on a page the user was typing into, move keyboard
   * focus back to the app so their keystrokes stop landing in that page.
   *
   * Only while this window is already the focused window. On macOS and Linux
   * `webContents.focus()` also focuses the owning window, which activates the
   * app: a scheduled source check would pull the user out of whatever
   * full-screen app they were in. When the window is in the background there
   * is nothing to protect, so nothing is done.
   */
  private focusApp(): void {
    if (
      this.pageMap.size > 0 &&
      this.window &&
      !this.window.isDestroyed() &&
      this.window.isFocused() &&
      [...this.pageMap.values()].some(
        (page) => !page.contents.isDestroyed() && page.contents.isFocused(),
      )
    )
      this.window.webContents.focus();
  }

  private hasRetainedPages(): boolean {
    // A detached automation Page can be gone while its native form is
    // still waiting. Only the form reclaimer can verify that it can close.
    return (
      this.visibleAttention() !== null ||
      this.tabAttentions.size > 0 ||
      this.parkedTabs.size > 0 ||
      this.personTabs.size > 0 ||
      this.applicationHandoffs.size > 0 ||
      this.preparedForms.size > 0
    );
  }

  private hasActiveAutomationResources(): boolean {
    return (
      this.pageMap.size > 0 ||
      this.bridge !== null ||
      this.connection !== null ||
      this.backstage !== null ||
      this.browserSession !== null
    );
  }

  private canIdleCloseAutomationSession(): boolean {
    return (
      this.operations.size === 0 &&
      !this.closing &&
      !this.closed &&
      this.hasActiveAutomationResources() &&
      !this.isPausedForPerson() &&
      !this.hasRetainedPages() &&
      !this.memoryCleanup &&
      (this.presentation === "minimized" || !this.viewport?.visible)
    );
  }

  private clearIdleAutomationCloseTimer(): void {
    this.idleTeardown.clear();
  }

  private scheduleIdleAutomationClose(): void {
    this.idleTeardown.schedule();
  }

  async releaseAutomationSession(): Promise<void> {
    // Workflow finally-blocks must not close a page handed to the user, nor
    // wait on Close while Close is waiting for those same workflows to settle.
    if (this.isPausedForPerson() || this.closing) return;
    // Another run (a search finishing seconds after an apply started) still
    // owns this browser; closing it now would abort that run as if the
    // person had stepped in. The last run to finish releases the browser.
    if (this.operations.size > 0) return;
    // A run that ends while the user is watching leaves its pages on screen,
    // and a run that stopped because it needs the user (sign-in, a challenge)
    // keeps the page it stopped on. Both are released on Close, or when the
    // panel is minimized with nothing left for the user to do.
    if (
      this.hasRetainedPages() ||
      (this.presentation !== "minimized" && this.viewport?.visible)
    ) {
      this.releasePending = true;
      this.emit();
      return;
    }
    await this.close("idle");
  }

  async close(reason: "idle" | "requested" | "window_closed"): Promise<void> {
    if (this.closePromise) {
      const pending = this.closePromise;
      if (reason === "requested") await this.stopEverythingForClose();
      return pending;
    }
    // A run can already be connecting before it has opened or claimed a tab.
    // Closing the last tab in that gap only hides the panel.
    if (reason === "idle" && this.operations.size > 0) return;
    this.closing = true;
    this.automationPageStagger.cancelPending();
    this.clearMemoryCleanupContinuation();
    this.clearIdleAutomationCloseTimer();
    this.memoryCleanupPending = false;
    this.memoryCleanupWaitingForCapacity = false;
    this.releasePending = false;
    const handover =
      reason === "requested" ? this.stopEverythingForClose() : null;
    if (reason === "window_closed")
      this.abortOperations("Stopped because the Nestor window closed.");
    else if (reason === "idle") this.disconnectAutomation();
    for (const timer of this.automationIdleTimers.values()) clearTimeout(timer);
    this.automationIdleTimers.clear();
    this.automationIdleUntil.clear();
    for (const timer of this.focusReleaseTimers.values()) clearTimeout(timer);
    this.focusReleaseTimers.clear();
    this.focusReleaseUntil.clear();
    this.focusEmulationDesired.clear();
    this.pageKnownActive.clear();
    this.pageLifecycleEpoch.clear();
    this.setPresentation("minimized");
    this.layout();
    this.emit();
    const closing = (async () => {
      try {
        await this.flushAllPersonHeldPreparedForms();
      } finally {
        this.applicationTabsClosed?.(null);
      }
      for (const id of [...this.pageMap.keys()]) {
        this.agentPresses.forget(id);
        this.closePage(id, { scheduleIdleClose: false });
      }
      this.pageMap.clear();
      this.tabLifecycle.clear();
      this.activeTabId = null;
      this.automationPlaceholderTabId = null;
      if (this.backstage && !this.backstage.isDestroyed())
        this.backstage.destroy();
      this.backstage = null;
      this.backstageUntilFocus = false;
      if (this.browserSession) {
        await this.browserSession.cookies.flushStore();
        // Workers must not outlive Close; cookies and site sign-in storage remain.
        await this.browserSession.clearStorageData({
          storages: ["serviceworkers", "cachestorage"],
        });
        await this.browserSession.closeAllConnections();
      }
    })().finally(() => {
      this.closed = true;
      this.closing = false;
      this.attention = null;
      this.attentionTabId = null;
      this.unboundSendNotice = null;
      this.lastMemorySampleAt = 0;
      this.automationPageStagger.reset();
      this.automationCommands.clear();
      this.focusedAutomationCommands.clear();
      this.applicationTabLabels.clear();
      this.applicationHandoffs.clear();
      this.tabAttentions.clear();
      this.finishedTabs.clear();
      this.parkedTabs.clear();
      this.heldTabs.clear();
      this.personTabs.clear();
      this.personInputTabs.clear();
      this.personInputAt.clear();
      this.personSendPressedAt.clear();
      this.personSendContext.clear();
      this.sentTabs.clear();
      this.lentTabs.clear();
      this.ownedTabs.clear();
      this.preparedForms.clear();
      this.preparedFormMarkedAt.clear();
      this.questionOnlyForms.clear();
      for (const timer of this.preparedFormSyncTimers.values())
        clearTimeout(timer);
      this.preparedFormSyncTimers.clear();
      this.preparedFormSyncPromises.clear();
      this.discardedFormLabels.clear();
      this.releasedOwnedTabs.clear();
      this.focusEmulationSync.clear();
      this.closingTabs.clear();
      this.tabLifecycle.clear();
      this.closePromise = null;
      this.emit();
    });
    this.closePromise = closing;
    if (handover) await handover;
    return closing;
  }
}

let browser: EmbeddedBrowser | null = null;
export function getEmbeddedBrowser(): EmbeddedBrowser {
  return (browser ??= new EmbeddedBrowser());
}
