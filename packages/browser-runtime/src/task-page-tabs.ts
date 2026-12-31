import type { ApplyRawPageHands } from "@nestor/contracts";

import type { Page } from "playwright";

import { auxiliaryClosers, activePages } from "./task-tabs/task-pages";

import {
  TaskTabs,
  currentHands,
  closeTabs,
  tabOperations,
} from "./task-tabs/tab-operations";

const sessions = new WeakMap<Page, ApplyRawPageHands>();

/** One task's pages, independent of the browser's selected tab and other jobs. */
export function withTaskPageTabs(
  primary: Page,
  create: (page: Page) => ApplyRawPageHands,
): ApplyRawPageHands {
  const previous = sessions.get(primary);
  if (previous) return previous;
  const tabs = new TaskTabs(primary, create);
  activePages.set(primary, () => tabs.active);
  auxiliaryClosers.set(primary, (keepSendTab) => closeTabs(tabs, keepSendTab));
  const base = create(primary);
  tabs.hands.set(primary, base);
  const operations = tabOperations(tabs);
  const wrapped = new Proxy(
    { ...base, ...operations },
    {
      get(target, key, receiver) {
        if (key in operations) {
          const operation: unknown = Reflect.get(target, key, receiver);
          return operation;
        }
        const value: unknown = Reflect.get(base, key);
        return typeof value === "function"
          ? (...args: unknown[]) => {
              const targetHands = currentHands(tabs);
              const method: unknown = Reflect.get(targetHands, key);
              if (typeof method !== "function")
                throw new Error("That browser mechanic is unavailable.");
              const result: unknown = Reflect.apply(method, targetHands, args);
              return result;
            }
          : value;
      },
    },
  );
  primary.once?.("close", () => {
    void closeTabs(tabs, false);
  });
  sessions.set(primary, wrapped);
  return wrapped;
}
