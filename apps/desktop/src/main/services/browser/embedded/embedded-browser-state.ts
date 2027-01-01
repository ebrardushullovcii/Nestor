import { MAX_LIVE_WAITING_FORMS } from "./application-forms/waiting-form-memory";
import { AutomationPageStaggerQueue } from "./automation/automation-page-stagger";
import type { BaseWindow, WebContentsView } from "electron";
import { type BrowserWindow, type Session } from "electron";
import type { Browser, Page } from "playwright";
import type {
  DesktopBrowserState,
  DesktopBrowserAttention,
  DesktopBrowserViewport,
} from "@nestor/contracts";
import { TabLifecycle } from "./tab-management/tab-lifecycle";
import { createAgentInputLedger } from "./automation/agent-input-ledger";
import type { BrowserCdpBridge } from "../cdp-bridge/browser-cdp-bridge";

import type { BrowserPasswords } from "../passwords/browser-passwords";
import type { IdleAutomationTeardown } from "./automation/idle-automation-teardown";
import type { BrowserCdpPage } from "../cdp-bridge/protocol";

export interface ViewRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserPage extends BrowserCdpPage {
  view: WebContentsView;
  createdAt: number;
  /** Which window currently holds the page's view; see `backstage`. */
  host: BaseWindow | null;
  lastBounds?: ViewRect;
  lastVisible?: boolean;
  borderRadiusApplied?: boolean;
}

export interface ActivityHooks {
  pause(reason: string): Promise<void>;
  resume(): Promise<void>;
  /**
   * The person handed back tabs they had stepped into. `owners` are the
   * owner keys of the runs that stepping in stopped, so the host can carry
   * those on.
   */
  handback?(owners: string[]): Promise<void>;
}

/**
 * Event-loop breathing window between consecutive backstage automation
 * WebContentsView creations so concurrent Search/Apply startup spreads
 * Chromium renderer spawns, native view setup, and CDP attachment across
 * non-blocking frames instead of stalling the main thread in one burst.
 */
const AUTOMATION_PAGE_CREATE_STAGGER_MS = 50;

/** Everything EmbeddedBrowser remembers while the app runs. */
export class BrowserState {
  readonly idleTeardown: IdleAutomationTeardown;

  constructor(idleTeardown: (state: BrowserState) => IdleAutomationTeardown) {
    this.idleTeardown = idleTeardown(this);
  }

  passwordManager: BrowserPasswords | null = null;
  window: BrowserWindow | null = null;
  backstage: BaseWindow | null = null;
  browserSession: Session | null = null;
  readonly pageMap = new Map<string, BrowserPage>();
  readonly closingTabs = new Set<string>();
  readonly tabLifecycle = new TabLifecycle();
  readonly pageListeners = new Set<(page: BrowserCdpPage) => void>();
  stateListeners = new Set<(state: DesktopBrowserState) => void>();
  activeTabId: string | null = null;
  unboundSendNotice: { id: string; tabId: string } | null = null;
  sourceAccessNotice: { id: string; site: string } | null = null;
  sentNotice: NonNullable<DesktopBrowserState["sentNotice"]> | null = null;
  /** The sent form's tabs; when the last one closes and none are left, the peek hides. */
  readonly sentTabs = new Set<string>();
  readonly personInputAt = new Map<string, number>();
  /**
   * When the person pressed a prepared form's send in their own window, by
   * tab. Kept here, not in the page, so the page moving on (a "finish your
   * application" step, a new document without the guard) cannot erase it.
   */
  readonly personSendPressedAt = new Map<string, number>();
  readonly applicationSendListeners = new Set<
    (press: { resultId: string; pressedAt: string; pageUrl: string }) => void
  >();
  readonly personSendContext = new Map<
    string,
    {
      confirmationBefore: string[];
      frameTreeNodeId?: number;
      origin?: string;
    }
  >();

  applicationTabLabels = new Map<
    string,
    {
      title: string;
      url: string;
      baseLabel: string;
      location?: string;
      reference: string;
    }
  >();

  automationPlaceholderTabId: string | null = null;
  presentation: DesktopBrowserState["presentation"] = "minimized";
  closed = true;
  closing = false;
  /** Mirror of Job Finder's own pause (Home's Pause). */
  activityPaused = false;
  /**
   * The person closed the browser from its menu while work ran. Background
   * work does not reopen it; their next deliberate start or Resume does.
   */
  closedByPerson = false;
  /** Tabs the person stepped into, with the owners of the runs that stopped. */
  readonly heldTabs = new Map<string, string[]>();
  /**
   * Tabs parked for the person (a source sign-in or check), with the banner
   * each one shows (null once the person dismissed it by working there).
   * Parked tabs are hidden from automation, so no other run can reuse,
   * navigate or close them while the person works there.
   */
  readonly parkedTabs = new Map<string, DesktopBrowserAttention | null>();
  /** Tabs the person opened themselves; automation never uses or closes them. */
  readonly personTabs = new Set<string>();
  readonly personInputTabs = new Set<string>();
  /**
   * Tabs the person lent the assistant by sending a message while looking at
   * them (ADR 0038). Only the assistant's lease works there; the person's own
   * click or key in the tab takes it back at once.
   */
  readonly lentTabs = new Set<string>();
  activityHooks: ActivityHooks | null = null;
  viewport: DesktopBrowserViewport | null = null;
  /** The last on-screen page size, for tabs sized while it is minimized. */
  lastUsableViewport: ViewRect = {
    x: 0,
    y: 0,
    width: 1100,
    height: 640,
  };
  backstageUntilFocus = false;
  readonly operations = new Map<AbortController, string>();
  readonly automationCommands = new Map<string, number>();
  readonly focusedAutomationCommands = new Map<string, number>();
  /** Pages whose focus emulation is currently held on (active command or short burst tail). */
  readonly focusEmulationDesired = new Map<string, boolean>();
  /** Short debounce timers releasing focus emulation after a burst of sequential input commands. */
  readonly focusReleaseTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  readonly focusReleaseUntil = new Map<string, number>();
  /** Per-page in-flight focus-emulation transitions, serialized so pipelined input stays ordered. */
  readonly focusEmulationSync = new Map<string, Promise<void>>();
  readonly automationIdleTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  readonly automationIdleUntil = new Map<string, number>();
  /** Pages already confirmed unfrozen; cleared before freezing or on destroy. */
  readonly pageKnownActive = new Set<string>();
  readonly pageLifecycleEpoch = new Map<string, number>();
  /** The agent's input, told apart from the person's by source. */
  readonly agentPresses = createAgentInputLedger();
  readonly operationClaims = new Map<
    AbortController,
    {
      id: string;
      owner: string | null;
      tabs: Set<string>;
      checkingSite?: string;
    }
  >();
  bridge: BrowserCdpBridge | null = null;
  connection: Promise<Browser> | null = null;
  attention: DesktopBrowserAttention | null = null;
  /** The tab that asked for help when no per-tab entry applies. */
  attentionTabId: string | null = null;
  /** Per-tab attention notices (e.g. kept-open CAPTCHA/sign-in handoffs), independent of other tabs and background automation. */
  readonly tabAttentions = new Map<string, DesktopBrowserAttention>();
  revision = 0;
  closePromise: Promise<void> | null = null;
  connectionGeneration = 0;
  handoverPromise: Promise<void> | null = null;
  releasePending = false;
  readonly automationPageStagger = new AutomationPageStaggerQueue(
    AUTOMATION_PAGE_CREATE_STAGGER_MS,
  );

  // A handoff belongs to a specific tab, even after its first click or an
  // OAuth redirect. It ends with its task, independently of transient notices.
  readonly applicationHandoffs = new Map<string, DesktopBrowserAttention>();

  readonly finishedTabs = new Set<string>();
  readonly ownedTabs = new Map<string, Set<string>>();
  readonly releasedOwnedTabs = new Set<string>();
  readonly preparedForms = new Map<string, number>();
  readonly preparedFormMarkedAt = new Map<string, number>();
  // Forms paused only on Needs you answers or an eligibility choice. The
  // person acts in Needs you, not on the page, and the form refills on
  // resume, so these never hold a kept-open slot (EverAI #726 and Netguru
  // #728 stayed open for minutes beside active work). Opening one moves it
  // back under the kept-open count.
  readonly questionOnlyForms = new Set<string>();
  preparedFormOrder = 0;
  liveWaitingLimit = MAX_LIVE_WAITING_FORMS;
  // A durable save or exact refill can still be in progress. Suppress
  // repeated work until the stored retry-after timestamp. Released
  // bindings take their deferral with them.
  readonly deferredReclaims = new WeakMap<Set<string>, number>();
  // Tabs already reclaimed by the runtime while waiting for native destroy.
  readonly reclaimedTabs = new WeakSet<Set<string>>();
  applicationTabsClosed: ((owner: string | null) => void) | null = null;
  readonly discardedFormLabels = new Map<
    string,
    {
      title: string;
      url: string;
      baseLabel: string;
      location?: string;
      reference: string;
    }
  >();
  reclaimPreparedForm:
    | ((owner: string, canDiscard: () => boolean) => Promise<boolean>)
    | null = null;
  persistPreparedForm: ((owner: string) => Promise<void>) | null = null;
  readonly preparedFormSyncTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  readonly preparedFormSyncPromises = new Map<string, Promise<void>>();

  siteIconsWatched = false;
  coalescedEmitTimer: ReturnType<typeof setTimeout> | null = null;

  memoryCleanup: Promise<void> | null = null;
  memoryCleanupPending = false;
  memoryCleanupDeferExcess = false;
  memoryCleanupContinuationTimer: ReturnType<typeof setTimeout> | null = null;
  memoryCleanupIdleTimer: ReturnType<typeof setTimeout> | null = null;
  memoryCleanupRetryTimer: ReturnType<typeof setTimeout> | null = null;
  memoryCleanupWaitingForCapacity = false;
  lastMemoryCleanupAt = 0;
  lastMemorySampleAt = 0;

  readonly automationPageTabIds = new WeakMap<Page, Promise<string | null>>();
}
