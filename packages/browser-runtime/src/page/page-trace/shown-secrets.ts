import type { Frame, Page } from "playwright";
import { isDetachedFrameError, readVisibleText } from "../visible-page-text";
import {
  hasRememberedVerificationSecrets,
  redactObservedMailboxText,
  redactVerificationText,
  verificationHistoryIsPrivate,
} from "@nestor/core/run-trace";
import {
  verificationRedactors,
  mailboxRedactors,
  attachCurrentVerificationRedactor,
  attachCurrentMailboxRedactor,
} from "./trace-privacy";

/** Runs in the page: keeps every text that appears or goes while the picture is taken, until the watch is stopped. */
function watchPassingText(watchKey: string): boolean {
  const host = window as unknown as Record<string, unknown>;
  const observed: string[] = [];
  const push = (text: string | null | undefined) => {
    if (!text || observed.length >= 200) return;
    const trimmed = text.trim();
    if (trimmed) observed.push(trimmed);
  };
  const recordRecord = (record: MutationRecord) => {
    if (record.type === "characterData") {
      push(record.oldValue);
      push(record.target.textContent);
    } else if (record.type === "attributes") {
      push(record.oldValue);
      if (record.target instanceof Element) {
        push(record.target.getAttribute("value"));
      }
    } else {
      for (const node of record.addedNodes) push(node.textContent);
      for (const node of record.removedNodes) push(node.textContent);
    }
  };
  const observeOpts: MutationObserverInit = {
    childList: true,
    subtree: true,
    characterData: true,
    characterDataOldValue: true,
    attributes: true,
    attributeFilter: ["value"],
    attributeOldValue: true,
  };
  const observedRoots = new Set<Node>();
  const observeTree = (root: Document | Element | ShadowRoot) => {
    if (!observedRoots.has(root)) {
      observedRoots.add(root);
      observer.observe(root, observeOpts);
    }
    if (root instanceof Element && root.shadowRoot) {
      observeTree(root.shadowRoot);
    }
    if ("querySelectorAll" in root) {
      for (const el of root.querySelectorAll("*")) {
        if (el.shadowRoot) observeTree(el.shadowRoot);
      }
    }
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      recordRecord(record);
      for (const node of record.addedNodes) {
        if (node instanceof Element) observeTree(node);
      }
    }
  });
  if (document.documentElement) {
    observeTree(document.documentElement);
  }
  const onFieldEvent = (event: Event) => {
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement
    ) {
      push(target.value);
    }
  };
  document.addEventListener("input", onFieldEvent, true);
  document.addEventListener("change", onFieldEvent, true);
  host[watchKey] = () => {
    for (const record of observer.takeRecords()) recordRecord(record);
    observer.disconnect();
    document.removeEventListener("input", onFieldEvent, true);
    document.removeEventListener("change", onFieldEvent, true);
    delete host[watchKey];
    return observed;
  };
  return true;
}

/** Runs in the page: what is typed in every input that shows. */
function readShownInputValues(): string[] {
  const out: string[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll(
      "input:not([type='hidden']), textarea",
    )) {
      if (
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
        el.value &&
        el.getClientRects().length > 0 &&
        getComputedStyle(el).visibility !== "hidden"
      ) {
        out.push(el.value);
      }
    }
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) collect(el.shadowRoot);
    }
  };
  collect(document);
  return out;
}

export interface TracePrivacy {
  hasActiveSecrets: boolean;
  checkChildFrames: boolean;
  redact: (value: string) => string;
}

/** What may not be shown from this page right now, and how to take it out of a text. */
export function readTracePrivacy(page: Page): TracePrivacy {
  if (hasRememberedVerificationSecrets()) {
    attachCurrentVerificationRedactor(page);
  }
  attachCurrentMailboxRedactor(page);
  const redactors = verificationRedactors.get(page);
  const pageMailboxRedactors = mailboxRedactors.get(page);
  const hasActiveSecrets =
    hasRememberedVerificationSecrets() || (redactors?.size ?? 0) > 0;
  const hasPrivateMailboxHistory =
    verificationHistoryIsPrivate() ||
    [...(pageMailboxRedactors ?? [])].some((r) => r.hasHistory());
  return {
    hasActiveSecrets,
    checkChildFrames: hasActiveSecrets || hasPrivateMailboxHistory,
    redact: (value) => {
      for (const redactKnown of redactors ?? []) value = redactKnown(value);
      value = redactVerificationText(value);
      for (const mailboxRedactor of pageMailboxRedactors ?? []) {
        if (mailboxRedactor.hasHistory()) value = mailboxRedactor.redact(value);
      }
      return redactObservedMailboxText(value);
    },
  };
}

const isDetached = (frame: Frame) =>
  typeof frame.isDetached === "function" && frame.isDetached();

export async function readChildFrameTexts(
  page: Page,
): Promise<{ texts: string[]; unreadable: boolean }> {
  const texts: string[] = [];
  let unreadable = false;
  if (typeof page.frames !== "function") return { texts, unreadable };
  const mainFrame =
    typeof page.mainFrame === "function" ? page.mainFrame() : null;
  for (const frame of page.frames()) {
    if (frame === mainFrame || isDetached(frame)) continue;
    if (typeof frame.locator !== "function") {
      unreadable = true;
      continue;
    }
    try {
      const body = frame.locator("body");
      if (typeof body.count === "function" && (await body.count()) === 0) {
        continue;
      }
      const frameText = await readVisibleText(body);
      if (frameText) texts.push(frameText);
    } catch (error) {
      if (isDetachedFrameError(frame, error)) continue;
      // Fail closed: an attached child frame we could not inspect may contain
      // an echoed secret or mailbox excerpt, so omit the screenshot.
      unreadable = true;
    }
  }
  return { texts, unreadable };
}

export async function hasSecretInShownInput(
  page: Page,
  { hasActiveSecrets, redact }: TracePrivacy,
): Promise<boolean> {
  if (!hasActiveSecrets) return false;
  for (const frame of page.frames()) {
    if (isDetached(frame) || typeof frame.evaluate !== "function") continue;
    const values = await frame
      .evaluate(readShownInputValues)
      .catch(() => [] as string[]);
    if (values.some((value) => redact(value) !== value)) return true;
  }
  return false;
}

/** Watches for a secret that shows only while the picture is taken. The returned function stops it and tells. */
export async function watchForPassingSecret(
  page: Page,
  { hasActiveSecrets, redact }: TracePrivacy,
  started: number,
): Promise<() => Promise<boolean>> {
  if (!hasActiveSecrets) return () => Promise.resolve(false);
  const token = `__nestorTransientWatch_${started}_${Math.random().toString(36).slice(2)}`;
  const watchedFrames: Frame[] = [];
  for (const frame of page.frames()) {
    if (isDetached(frame) || typeof frame.evaluate !== "function") continue;
    const installed = await frame
      .evaluate(watchPassingText, token)
      .catch(() => false);
    if (installed) watchedFrames.push(frame);
  }
  return async () => {
    let sawSecret = false;
    for (const frame of watchedFrames) {
      if (isDetached(frame)) continue;
      const observed = await frame
        .evaluate((watchKey) => {
          const host = window as unknown as Record<
            string,
            (() => string[]) | undefined
          >;
          const stop = host[watchKey];
          return typeof stop === "function" ? stop() : ([] as string[]);
        }, token)
        .catch(() => [] as string[]);
      if (observed.some((value) => redact(value) !== value)) sawSecret = true;
    }
    return sawSecret;
  };
}
