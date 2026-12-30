import type { ApplyRawPageHands, RawApplyPage } from "@nestor/contracts";

/**
 * The tab the person lent the assistant (ADR 0038). A lease covers exactly
 * that tab and the tabs the task opens from it; the person's click or key in
 * it, closing it, Stop, or the end of the task revokes it.
 */
export interface AssistantBrowserLease {
  leaseId: string;
  /** True for a tab the person lent, rather than one this task opened. */
  borrowed?: boolean;
  /** Rechecks whether the current page retains a saved application. */
  isApplicationBound(): Promise<boolean>;
  /** Exact retained result this turn may edit; navigation and send stay closed. */
  applicationResultId?: string;
  tabId: string;
  /** Aborted when the lease is revoked. */
  revoked: AbortSignal;
  /** Mechanics on the lease's current page (it moves into a popup it adopts). */
  hands: ApplyRawPageHands;
  currentUrl(): string;
  /** Tabs the task opened from the lent tab, with their order for adoption. */
  childTabIds(): string[];
  /** A still of the page, for image-capable routes. */
  screenshot?(): Promise<{ dataUrl: string } | null>;
  release(reason: string): Promise<void>;
}

export interface AssistantBrowserPort {
  /** Shows the focused tab without lending it or taking it over. */
  show?(): Promise<void>;
  /** The tab on screen now, if the browser is open. */
  visibleTab(): { tabId: string; url: string; title: string | null } | null;
  /**
   * Reads the exact retained form of one application attempt without lending,
   * showing or focusing its tab; passwords come back empty. Null when that
   * form's tab is gone.
   */
  inspectApplication?(
    applicationResultId: string,
  ): Promise<RawApplyPage | null>;
  lease(input: {
    tabId: string | null;
    applicationResultId?: string;
    onApplicationChange?: (recordId: string, field: string) => Promise<void>;
    conversationId: string;
    turnId: string;
    signal?: AbortSignal;
    /** When no tab is lent, the task may open its own at this address. */
    openUrl?: string | null;
  }): Promise<AssistantBrowserLease>;
}
