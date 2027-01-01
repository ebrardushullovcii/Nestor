import { forwardPageSelfLimitHit } from "@nestor/core";
import {
  installPageMessageRecorderInPage,
  PAGE_MESSAGE_CONSOLE_PREFIX,
} from "@nestor/browser-runtime/apply-page";
import { randomUUID } from "node:crypto";
import { parseSendObserverNotice, sendObserverSource } from "./send-observer";
import type { BrowserState } from "../embedded-browser-state";
import { type BrowserPage } from "../embedded-browser-state";
import {
  notePageMessage,
  noteBoundSend,
  noteUnboundSend,
} from "./send-notices";

/** Hears the person's own send and what the page says through its alerts. */
export function observePageSends(state: BrowserState, page: BrowserPage): void {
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
    const isPreparedTab = [...state.preparedForms.keys()].some((owner) =>
      state.ownedTabs.get(owner)?.has(page.id),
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
    if (details.message === submitNoticeToken) noteUnboundSend(state, page.id);
    else if (details.message.startsWith(boundSendToken)) {
      try {
        const payloadAt = details.message.indexOf("{");
        const frame = boundSendFrames.get(details.message.slice(0, payloadAt));
        if (!frame) return;
        const payload = parseSendObserverNotice(
          details.message.slice(payloadAt),
        );
        if (!payload) return;
        noteBoundSend(state, page.id, {
          confirmationBefore: payload.confirmationBefore,
          ...frame,
        });
      } catch {
        /* An unreadable page notice supplies no send evidence. */
      }
    } else if (details.message.startsWith(PAGE_MESSAGE_CONSOLE_PREFIX))
      notePageMessage(
        state,
        page.id,
        details.message.slice(PAGE_MESSAGE_CONSOLE_PREFIX.length),
      );
  });
  page.contents.once("destroyed", () => boundSendFrames.clear());
}
