import { pageMessageReadsAsFailure } from "@nestor/browser-runtime/apply-page";
import { randomUUID } from "node:crypto";
import type { DesktopBrowserState } from "@nestor/contracts";
import type { BrowserState } from "../embedded-browser-state";
import { emit } from "../window/published-state";
import { requestAttention } from "../window/attention";
import { triggerPreparedFormSync } from "./prepared-form-saves";
import { setPresentation } from "../window/presentation";

export function onApplicationSendPressed(
  state: BrowserState,
  listener: (press: {
    resultId: string;
    pressedAt: string;
    pageUrl: string;
  }) => void,
): () => void {
  state.applicationSendListeners.add(listener);
  return () => {
    state.applicationSendListeners.delete(listener);
  };
}

/** A prompt to record an outcome, never evidence that the site received it. */
/**
 * What a page said through its own alert, as a banner on the person's tab.
 * A run reads its own pages' messages and says what they mean itself.
 */
export function notePageMessage(
  state: BrowserState,
  tabId: string,
  recorded: string,
): void {
  if (
    !state.personInputTabs.has(tabId) &&
    !state.personTabs.has(tabId) &&
    !state.heldTabs.has(tabId)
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
    site = new URL(state.pageMap.get(tabId)?.contents.getURL() ?? "").hostname;
  } catch {
    /* An unreadable address keeps the plain wording. */
  }
  requestAttention(
    state,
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
export function noteBoundSend(
  state: BrowserState,
  tabId: string,
  context: {
    confirmationBefore: string[];
    frameTreeNodeId?: number;
    origin?: string;
  } = { confirmationBefore: [] },
): void {
  if (!state.personInputTabs.has(tabId)) return;
  if (Date.now() - (state.personInputAt.get(tabId) ?? 0) > 2_000) return;
  state.personSendPressedAt.set(tabId, Date.now());
  state.personSendContext.set(tabId, context);
  const pageUrl = state.pageMap.get(tabId)?.contents.getURL();
  if (pageUrl)
    for (const [resultId, tabs] of state.ownedTabs)
      if (tabs.has(tabId)) {
        void triggerPreparedFormSync(state, resultId);
        for (const listener of state.applicationSendListeners)
          listener({
            resultId,
            pressedAt: new Date(
              state.personSendPressedAt.get(tabId)!,
            ).toISOString(),
            pageUrl,
          });
      }
}

export function noteUnboundSend(state: BrowserState, tabId: string): void {
  if (Date.now() - (state.personInputAt.get(tabId) ?? 0) > 2_000) return;
  if (state.applicationTabLabels.has(tabId)) return;
  state.personInputAt.delete(tabId);
  state.unboundSendNotice = { id: randomUUID(), tabId };
  emit(state);
}

export function noteSourceAccess(state: BrowserState, site: string): void {
  state.sourceAccessNotice = { id: randomUUID(), site };
  if (state.pageMap.size === 0) setPresentation(state, "minimized");
  emit(state);
}

/**
 * The person's own Send went through. Called before the form's tabs close,
 * so closing the last of them can hide the peek instead of leaving an
 * empty browser behind.
 */
export function noteSent(
  state: BrowserState,
  owner: string,
  sent: Omit<NonNullable<DesktopBrowserState["sentNotice"]>, "id">,
): void {
  state.sentTabs.clear();
  for (const id of state.ownedTabs.get(owner) ?? []) state.sentTabs.add(id);
  state.sentNotice = {
    id: randomUUID(),
    ...sent,
    company: sent.company.slice(0, 200),
    title: sent.title.slice(0, 300),
  };
  emit(state);
}
