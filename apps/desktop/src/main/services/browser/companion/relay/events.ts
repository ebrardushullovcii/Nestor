import { identity } from "../companion-auth";
import type { Params } from "../companion-rpc";
import type { RelayState } from "./relay-state";
import { type EventListener, heard } from "./relay-state";
import { notifyChanged } from "./status";

export function dropConnection(relay: RelayState, id: string) {
  const connection = relay.connections.get(id);
  if (!connection) return;
  relay.connections.delete(id);
  relay.unsupportedMethods.delete(id);
  if (relay.meeting?.connection === connection) relay.meeting.end();
  connection.disconnect();
  passEvent(relay, id, "browser.disconnected", {});
  notifyChanged(relay);
}

export function listenForEvents(
  relay: RelayState,
  id: string,
  listener: EventListener,
) {
  const set = relay.listeners.get(id) ?? new Set<EventListener>();
  relay.listeners.set(id, set);
  set.add(listener);
  return () => {
    set.delete(listener);
    if (!set.size) relay.listeners.delete(id);
  };
}

export function passEvent(
  relay: RelayState,
  id: string,
  event: string,
  params: Params,
) {
  const connection = relay.connections.get(id);
  const tabs = connection?.tabs;
  if (
    event === "tab.closed" &&
    typeof params.tabId === "number" &&
    connection?.tabs.delete(params.tabId)
  ) {
    const pages = relay.handoffs.get(connection);
    if (pages) {
      for (const [key, entry] of pages)
        if (entry.tabId === params.tabId) pages.delete(key);
    }
    notifyChanged(relay);
  }
  if (
    event === "tab.popup" &&
    typeof params.tabId === "number" &&
    typeof params.openerTabId === "number" &&
    tabs?.has(params.openerTabId)
  ) {
    tabs.add(params.tabId);
    notifyChanged(relay);
  }
  if (event === "browser.identity") {
    const info = identity(params);
    const record = relay.store.get(id);
    if (record && info.name) {
      const { browser, token } = record;
      relay.store.save({
        token,
        browser: {
          ...browser,
          name: info.name,
          browserFamily: browser.browserFamily ?? info.browserFamily,
          profileLabel: browser.profileLabel ?? info.profileLabel,
        },
      });
      notifyChanged(relay);
    }
  }
  for (const listener of relay.listeners.get(id) ?? [])
    heard(() => listener(event, params));
}
