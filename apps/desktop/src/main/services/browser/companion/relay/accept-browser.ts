import {
  NESTOR_COMPANION_PROTOCOL_VERSION as protocolVersion,
  type CompanionPairedBrowser,
} from "@nestor/contracts";
import type { WebSocket } from "ws";
import type { Challenge, Grant } from "../companion-auth";
import { CompanionConnection, isObject, type Params } from "../companion-rpc";
import type { RelayState } from "./relay-state";
import { notifyConnectionWaiters } from "./waiters";
import { notifyChanged } from "./status";
import { dropConnection, passEvent } from "./events";
import { savePin } from "./pinned-browser";

/** Names the browser after the profile the person opened the pairing for. */
function describePairedBrowser(
  relay: RelayState,
  grant: Grant,
  targetProfileKey: string | null,
): CompanionPairedBrowser {
  const profile =
    grant.wrappedToken && targetProfileKey
      ? relay.profiles.get(targetProfileKey)?.profile
      : null;
  if (!profile) return grant.browser;
  return {
    ...grant.browser,
    name: profile.browserLabel,
    browserFamily: profile.family,
    profileDirectory: profile.profileDirectory,
    profileLabel: profile.profileLabel,
  };
}

/** Remembers the browser that just proved itself, and pins it when it takes the pinned one's place. */
function savePairedBrowser(
  relay: RelayState,
  browser: CompanionPairedBrowser,
  { token, wrappedToken }: Grant,
): void {
  const currentPref = relay.options.preference();
  const existingPinned = currentPref.pinnedBrowserId
    ? (relay.store.get(currentPref.pinnedBrowserId)?.browser ?? null)
    : null;
  const firstPair = !!wrappedToken && !relay.store.list().length;
  const samePinnedProfile = Boolean(
    existingPinned &&
    existingPinned.browserFamily &&
    browser.browserFamily &&
    existingPinned.browserFamily === browser.browserFamily &&
    existingPinned.profileDirectory &&
    browser.profileDirectory &&
    existingPinned.profileDirectory === browser.profileDirectory,
  );
  const shouldPin =
    Boolean(wrappedToken) &&
    (!existingPinned ||
      !relay.connections.has(existingPinned.id) ||
      samePinnedProfile);
  relay.store.save({ browser, token });
  if (wrappedToken && browser.browserFamily && browser.profileDirectory) {
    for (const prior of relay.store.list()) {
      if (
        prior.id !== browser.id &&
        !relay.connections.has(prior.id) &&
        prior.browserFamily === browser.browserFamily &&
        prior.profileDirectory === browser.profileDirectory
      ) {
        relay.store.remove(prior.id);
        relay.unsupportedMethods.delete(prior.id);
        relay.launchCooldownUntil.delete(prior.id);
      }
    }
  }
  if (shouldPin) {
    try {
      savePin(relay, browser, firstPair);
    } catch (error) {
      relay.store.remove(browser.id);
      throw error;
    }
  }
}

function receiveFromBrowser(
  relay: RelayState,
  id: string,
  socket: WebSocket,
  message: Params,
): void {
  const connection = relay.connections.get(id);
  if (connection?.socket !== socket) return;
  if (message.type === "meeting") {
    if (
      relay.meeting?.connection === connection &&
      message.id === relay.meeting.id
    )
      relay.meeting.receive(message.payload);
    return;
  }
  if (message.type === "rpc_result") connection.receive(message);
  if (
    message.type === "event" &&
    typeof message.event === "string" &&
    isObject(message.params)
  )
    passEvent(relay, id, message.event, message.params);
}

/** The browser is paired: its line opens and everyone waiting for it goes on. */
function openBrowserLine(
  relay: RelayState,
  socket: WebSocket,
  browser: CompanionPairedBrowser,
  wrappedToken: Grant["wrappedToken"],
): void {
  const { id } = browser;
  dropConnection(relay, id);
  relay.unsupportedMethods.delete(id);
  relay.connections.set(id, new CompanionConnection(socket));
  if (relay.reconnecting?.browserId === id) relay.reconnecting = undefined;
  relay.launchCooldownUntil.delete(id);
  socket.send(
    JSON.stringify({
      type: "ready",
      browserId: id,
      browserName: browser.name,
      protocolVersion,
      wrappedToken,
    }),
  );
  notifyConnectionWaiters(relay, id);
  notifyChanged(relay);
}

const REFUSALS: Record<string, string> = {
  invalid_code: "Check the pairing code and try again.",
  rate_limited: "Too many attempts. Start pairing again.",
  unpaired: "Pair this browser with Nestor.",
  incompatible: "Check the Nestor Companion version.",
};

export function acceptBrowser(
  relay: RelayState,
  socket: WebSocket,
  endpoint: string,
) {
  let challenge: Challenge | undefined;
  let id: string | undefined;
  let closed = false;
  const deadline = setTimeout(() => socket.terminate(), 15000);
  deadline.unref();
  function fail(code: string) {
    closed = true;
    socket.send(
      JSON.stringify({
        type: "error",
        code,
        message: REFUSALS[code],
      }),
    );
    socket.close();
  }
  socket.on("error", () => socket.terminate());
  socket.on("close", () => {
    clearTimeout(deadline);
    challenge?.abandon?.();
    if (id && relay.connections.get(id)?.socket === socket)
      dropConnection(relay, id);
  });
  socket.on("message", (bytes, binary) => {
    if (closed || !relay.server || socket.readyState !== socket.OPEN) return;
    try {
      if (binary || !Buffer.isBuffer(bytes) || (!id && bytes.length > 8192))
        return fail("incompatible");
      const message: unknown = JSON.parse(bytes.toString());
      if (!isObject(message)) return fail("incompatible");
      if (id) {
        receiveFromBrowser(relay, id, socket, message);
        return;
      }
      if (!challenge) {
        const next = relay.auth.begin(message, endpoint);
        if (typeof next === "string") return fail(next);
        challenge = next;
        socket.send(JSON.stringify(next.message));
        return;
      }
      const targetProfileKey = relay.auth.pairing?.targetProfileKey ?? null;
      const grant = challenge.finish(message);
      if (typeof grant === "string") return fail(grant);
      challenge = undefined;
      const browser = describePairedBrowser(relay, grant, targetProfileKey);
      savePairedBrowser(relay, browser, grant);
      id = browser.id;
      clearTimeout(deadline);
      openBrowserLine(relay, socket, browser, grant.wrappedToken);
    } catch {
      fail("incompatible");
    }
  });
}
