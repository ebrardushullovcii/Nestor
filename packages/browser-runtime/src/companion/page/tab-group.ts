import type { ApplyPageSession } from "@nestor/contracts";
import { CompanionTab } from "../companion-tab";
import { trackPopups } from "../companion-popups";
import type { CompanionTabOptions } from "../tab/tab-state";

export interface CompanionCdpPageOptions extends CompanionTabOptions {
  signal?: AbortSignal;
  onReturnToOpener?: () => void;
  /** Shared by the runtime for the lifetime of a binding, including a reopened page. */
  issued?: Set<string>;
}

type PageOperations =
  | "readMailboxSession"
  | "readProviderSessions"
  | "adoptOpenedTab"
  | "openTab"
  | "switchTab"
  | "closeTab"
  | "closeAuxiliaryTabs"
  | "watchFormMutations"
  | "screenshot"
  | "pointer"
  | "inspectPicker"
  | "selectOption"
  | "typeKeys"
  | "readOptions"
  | "readLinkedText";

export type CompanionHands = ApplyPageSession &
  Required<Pick<ApplyPageSession, PageOperations>>;

/** One application's tabs in the person's browser: its own, and the ones opened from it. */
export class TabGroup {
  readonly tabs = new Map<string, CompanionTab>();
  readonly openers = new WeakMap<CompanionTab, CompanionTab>();
  readonly popups: ReturnType<typeof trackPopups>;
  primary!: CompanionTab;
  active!: CompanionTab;
  sendTab: CompanionTab | undefined;
  signal: AbortSignal | undefined;

  constructor(readonly options: CompanionCdpPageOptions) {
    this.signal = options.signal;
    this.popups = trackPopups(options.transport, options.browserId, (id) =>
      this.tabs.has(String(id)),
    );
  }
}

export async function attachTab(
  group: TabGroup,
  tabId: number,
  opener?: CompanionTab,
): Promise<CompanionTab> {
  const tab = new CompanionTab({
    transport: group.options.transport,
    browserId: group.options.browserId,
    prefix: tabId === group.options.tabId ? "" : "t" + tabId + "-",
    tabId,
    ...(group.options.onCommandTimeout
      ? { onCommandTimeout: group.options.onCommandTimeout }
      : {}),
    onDetach: (event) => {
      group.tabs.delete(String(tabId));
      // Closing a mailbox or a sign-in popup does not close the form.
      // Losing the primary page, a send tab or control of the task does.
      if (
        event.reason === "tab_closed" &&
        tabId !== group.options.tabId &&
        tab !== group.sendTab
      ) {
        if (tab === group.active) {
          group.active =
            opener && group.tabs.has(String(opener.id))
              ? opener
              : group.primary;
          group.options.onReturnToOpener?.();
        }
        return;
      }
      group.options.onDetach?.(event);
    },
  });
  tab.signal = group.signal;
  if (opener) group.openers.set(tab, opener);
  group.tabs.set(String(tabId), tab);
  try {
    await tab.attach();
    return tab;
  } catch (error) {
    group.tabs.delete(String(tabId));
    await tab.dispose(true);
    throw error;
  }
}

export async function closeOtherTabs(
  group: TabGroup,
  keepTabId?: string,
): Promise<void> {
  await group.popups.closePending();
  // A board can open an employer tab which opens its own sign-in.
  // Closing the employer would strand the return from that sign-in.
  const retained = new Set<CompanionTab>();
  let current = keepTabId ? group.tabs.get(keepTabId) : undefined;
  while (current) {
    retained.add(current);
    current = group.openers.get(current);
  }
  for (const [id, tab] of group.tabs)
    if (tab !== group.primary && tab !== group.sendTab && !retained.has(tab)) {
      group.tabs.delete(id);
      if (tab === group.active) group.active = group.primary;
      await tab.dispose(true);
    }
}
