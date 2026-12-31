import type { ApplyPageSession } from "@nestor/contracts";

import type { CompanionTab } from "./companion-tab";

import { companionSessionReaders } from "./companion-mailbox";

import {
  type CompanionCdpPageOptions,
  type CompanionHands,
  TabGroup,
  attachTab,
} from "./page/tab-group";

import {
  writingHands,
  clickingHands,
  readingHands,
  tabHands,
  guardHands,
} from "./page/page-hands";
export interface CompanionCdpPage extends CompanionHands {
  readonly session: ApplyPageSession;
  readonly sendAttempted: boolean;
  readonly active: CompanionTab;
  readonly primary: CompanionTab;
  readonly issued: Set<string>;
  setSignal(signal: AbortSignal | undefined): void;
  dispose(close?: boolean): Promise<void>;
  keepSendTab(): void;
}

export async function createCompanionCdpPage(
  options: CompanionCdpPageOptions,
): Promise<CompanionCdpPage> {
  const group = new TabGroup(options);
  try {
    group.primary = group.active = await attachTab(group, options.tabId);
  } catch (error) {
    await group.popups.dispose(true);
    throw error;
  }
  const { primary } = group;
  const hands: CompanionHands = {
    ...companionSessionReaders(primary, () => [...group.tabs.values()]),
    ...readingHands(group),
    ...writingHands(group),
    ...clickingHands(group),
    ...tabHands(group),
    ...guardHands(group),
  };
  return {
    ...hands,
    session: hands,
    get sendAttempted() {
      return !!group.sendTab;
    },
    get active() {
      return group.active;
    },
    primary,
    issued: options.issued ?? new Set(),
    keepSendTab() {
      group.sendTab = group.active;
    },
    setSignal(next) {
      group.signal = next;
      for (const tab of group.tabs.values()) tab.signal = next;
    },
    async dispose(close = false) {
      await group.popups.dispose(close);
      await Promise.all(
        [...group.tabs.values()].map((tab) => tab.dispose(close)),
      );
      group.tabs.clear();
    },
  };
}
