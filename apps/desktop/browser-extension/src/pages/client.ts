// The onboarding and settings pages' link to the service worker, plus small DOM helpers they share.

import { formatPairingCode, normalizePairingCode } from "../shared/pairing";
import {
  decodePageUpdate,
  STATUS_PORT_NAME,
  type CompanionSettings,
  type CompanionStatus,
  type ConnectionState,
  type PageCommand,
} from "../shared/state";

export type Client = {
  send(command: PageCommand): void;
  onStatus(listener: (status: CompanionStatus) => void): void;
  /** Resolves with the outcome of the next pairing attempt. */
  pair(code: string): Promise<{ ok: boolean; message: string }>;
  saveSettings(patch: Partial<CompanionSettings>): void;
};

export function connectClient(): Client {
  const statusListeners = new Set<(status: CompanionStatus) => void>();
  const pairListeners = new Set<
    (result: { ok: boolean; message: string }) => void
  >();
  let port: chrome.runtime.Port | undefined;
  let last: CompanionStatus | undefined;

  const open = (): chrome.runtime.Port => {
    const next = chrome.runtime.connect({ name: STATUS_PORT_NAME });
    next.onMessage.addListener((message) => {
      const update = decodePageUpdate(message);
      if (!update) return;
      if (update.type === "status") {
        last = update.status;
        for (const listener of statusListeners) listener(update.status);
      } else {
        for (const listener of pairListeners)
          listener({ ok: update.ok, message: update.message });
        pairListeners.clear();
      }
    });
    // The worker was suspended or reloaded: reconnect so the page keeps getting status.
    next.onDisconnect.addListener(() => {
      port = undefined;
      setTimeout(() => {
        port ??= open();
      }, 500);
    });
    return next;
  };
  port = open();

  const send = (command: PageCommand) => {
    port ??= open();
    port.postMessage(command);
  };

  return {
    send,
    onStatus(listener) {
      statusListeners.add(listener);
      if (last) listener(last);
    },
    pair(code) {
      return new Promise((resolve) => {
        pairListeners.add(resolve);
        send({ type: "pair", code });
      });
    },
    saveSettings(patch) {
      send({ type: "settings", patch });
    },
  };
}

export function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`Missing #${id}`);
  return element;
}

export function show(element: HTMLElement, visible: boolean): void {
  element.hidden = !visible;
}

/** Keeps a code field readable as XXXX-XXXX while the person types or pastes. */
export function bindCodeInput(input: HTMLInputElement): void {
  input.addEventListener("input", () => {
    const raw = input.value
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, "")
      .slice(0, 8);
    input.value = raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
  });
}

export function codeIsComplete(value: string): boolean {
  return normalizePairingCode(value) !== undefined;
}

/** A `?pair=XXXX-XXXX` (or `#pair=`) code Nestor opened this page with. */
export function linkedCode(): string | undefined {
  const fromQuery = new URLSearchParams(location.search).get("pair");
  const fromHash = new URLSearchParams(location.hash.replace(/^#/, "")).get(
    "pair",
  );
  const code = formatPairingCode(fromQuery ?? fromHash ?? "");
  return code || undefined;
}

const STATE_TEXT: Record<
  ConnectionState,
  { title: string; detail: string; tone: "ok" | "wait" | "off" | "warn" }
> = {
  searching: {
    title: "Looking for Nestor",
    detail: "Open the Nestor app on this computer.",
    tone: "off",
  },
  unpaired: {
    title: "Not connected yet",
    detail: "Start the setup in Nestor and this browser connects by itself.",
    tone: "wait",
  },
  waiting_to_pair: {
    title: "Nestor is ready to connect",
    detail:
      "It connects by itself in a moment. If it doesn’t, type the code Nestor shows.",
    tone: "wait",
  },
  connecting: {
    title: "Connecting to Nestor",
    detail: "This takes a moment.",
    tone: "wait",
  },
  connected: {
    title: "Connected to Nestor",
    detail:
      "Nestor can open tabs in this browser and see the meeting you choose.",
    tone: "ok",
  },
  incompatible: {
    title: "Update needed",
    detail: "Nestor and this companion speak different versions.",
    tone: "warn",
  },
};

export function describeState(status: CompanionStatus): {
  title: string;
  detail: string;
  tone: string;
} {
  const base = STATE_TEXT[status.state];
  if (status.state === "connected" && status.browserName)
    return {
      ...base,
      detail: `Nestor knows this browser as “${status.browserName}”.`,
    };
  if (status.error && status.state !== "connected")
    return { ...base, detail: status.error.message };
  return base;
}

export function renderStatusBadge(
  element: HTMLElement,
  status: CompanionStatus,
): void {
  const described = describeState(status);
  element.dataset.tone = described.tone;
  element.textContent = described.title;
}
