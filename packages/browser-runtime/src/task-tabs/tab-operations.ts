import type {
  ApplyRawPageHands,
  ApplyNavigationResult,
} from "@nestor/contracts";
import {
  isVerificationMailboxUrl,
  setAuxiliaryVerificationTraceOmitted,
} from "@nestor/core/run-trace";
import type { Page } from "playwright";
import { withNavigationLiveness } from "../page/browser-navigation";
import { markPrivateTracePage } from "../page/page-trace/trace-privacy";
import { taskSendPage, owners } from "./task-pages";
import { readMailboxSession } from "./mailbox-session";
import { readProviderSessions } from "./provider-sessions";

/** The tabs of one task: the form's own tab and the ones opened beside it. */
export class TaskTabs {
  readonly pages: Map<string, Page>;
  readonly hands = new WeakMap<Page, ApplyRawPageHands>();
  readonly mailboxPages = new WeakSet<Page>();
  active: Page;
  nextId = 0;

  constructor(
    readonly primary: Page,
    readonly create: (page: Page) => ApplyRawPageHands,
  ) {
    this.pages = new Map([["form", primary]]);
    this.active = primary;
  }
}

export function currentHands(tabs: TaskTabs): ApplyRawPageHands {
  if (tabs.active.isClosed?.()) tabs.active = tabs.primary;
  let result = tabs.hands.get(tabs.active);
  if (!result) {
    result = tabs.create(tabs.active);
    tabs.hands.set(tabs.active, result);
  }
  return result;
}

function syncMailboxPrivacy(tabs: TaskTabs, targetUrl?: string): void {
  const { active, mailboxPages } = tabs;
  if (
    active !== tabs.primary &&
    isVerificationMailboxUrl(targetUrl ?? active.url())
  ) {
    mailboxPages.add(active);
    markPrivateTracePage(active);
  }
  setAuxiliaryVerificationTraceOmitted(mailboxPages.has(active));
}

export async function closeTabs(
  tabs: TaskTabs,
  keepSendTab: boolean,
): Promise<void> {
  tabs.active = tabs.primary;
  syncMailboxPrivacy(tabs);
  const sendPage = keepSendTab ? taskSendPage(tabs.primary) : null;
  await Promise.all(
    [...tabs.pages]
      .filter(([id, page]) => id !== "form" && page !== sendPage)
      .map(async ([id, page]) => {
        await page.close().catch(() => undefined);
        tabs.pages.delete(id);
      }),
  );
}

type TabOperations = Pick<
  ApplyRawPageHands,
  | "openTab"
  | "switchTab"
  | "closeTab"
  | "closeAuxiliaryTabs"
  | "readMailboxSession"
  | "readProviderSessions"
  | "readPage"
>;

async function openTab(
  tabs: TaskTabs,
  url: string,
): Promise<ApplyNavigationResult> {
  const { primary } = tabs;
  const page = await primary.context().newPage();
  tabs.pages.set(`tab${++tabs.nextId}`, page);
  tabs.active = page;
  syncMailboxPrivacy(tabs, url);
  try {
    await owners.get(primary)?.(page);
    await withNavigationLiveness(page, () =>
      page.goto(url, { waitUntil: "domcontentloaded", timeout: 0 }),
    );
    syncMailboxPrivacy(tabs);
    return { ok: true, url: page.url() };
  } catch {
    return {
      ok: false,
      error:
        "The new tab could not load. The application form remains open; observe the tabs and try another route.",
    };
  }
}

async function switchTab(
  tabs: TaskTabs,
  id: string,
): Promise<ApplyNavigationResult> {
  const page = tabs.pages.get(id);
  if (!page || page.isClosed())
    return { ok: false, error: "That task tab is no longer open." };
  tabs.active = page;
  syncMailboxPrivacy(tabs);
  await owners.get(tabs.primary)?.(page);
  await page.bringToFront();
  return { ok: true, url: page.url() };
}

async function closeTab(
  tabs: TaskTabs,
  id: string,
): Promise<ApplyNavigationResult> {
  const page = tabs.pages.get(id);
  if (!page || page.isClosed())
    return { ok: false, error: "That task tab is no longer open." };
  if (page === tabs.primary)
    return {
      ok: false,
      error:
        "The application stays bound to its form tab. Close an auxiliary tab or finish the task.",
    };
  await page.close();
  tabs.pages.delete(id);
  if (tabs.active === page) tabs.active = tabs.primary;
  syncMailboxPrivacy(tabs);
  return { ok: true, url: tabs.active.url() };
}

async function readPageWithTabs(tabs: TaskTabs) {
  const mechanics = currentHands(tabs);
  syncMailboxPrivacy(tabs);
  const observation = await mechanics.readPage();
  syncMailboxPrivacy(tabs);
  const open = await Promise.all(
    [...tabs.pages]
      .filter(([, page]) => !page.isClosed())
      .map(async ([id, page]) => ({
        id,
        url: page.url(),
        title: await page.title().catch(() => ""),
        active: page === tabs.active,
        primary: page === tabs.primary,
      })),
  );
  return { ...observation, tabs: open };
}

export const tabOperations = (tabs: TaskTabs): TabOperations => ({
  readPage: () => readPageWithTabs(tabs),
  openTab: (url) => openTab(tabs, url),
  switchTab: (id) => switchTab(tabs, id),
  closeTab: (id) => closeTab(tabs, id),
  closeAuxiliaryTabs: () => closeTabs(tabs, true),
  readProviderSessions: () => readProviderSessions(tabs.primary),
  readMailboxSession: () => readMailboxSession(tabs.primary),
});
