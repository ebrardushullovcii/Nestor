// Storage keys, user settings and the status the worker shows on the onboarding and settings pages.

import {
  isBrowserFamily,
  isJsonObject,
  isRelayPort,
  type BrowserFamily,
} from "./protocol";
import { normalizePairingCode } from "./pairing";

/** chrome.storage.local keys. All are namespaced so they never collide with another extension build's data. */
export const STORAGE = {
  credential: "nestorCompanion.credential",
  /** Connections to other Nestors on this computer, newest first. */
  others: "nestorCompanion.otherCredentials",
  pendingCode: "nestorCompanion.pendingCode",
  settings: "nestorCompanion.settings",
  provenPort: "nestorCompanion.provenPort",
  /** The build on disk this extension last reloaded for. */
  reloadedFor: "nestorCompanion.reloadedFor",
} as const;

/** chrome.storage.session keys: survive a worker restart, not a browser restart (tab ids don't either). */
export const SESSION = {
  attachedTabs: "nestorCompanion.attachedTabs",
  ownedTabs: "nestorCompanion.ownedTabs",
  ownedGroups: "nestorCompanion.ownedGroups",
  personalHandoffs: "nestorCompanion.personalHandoffs",
  agentWindow: "nestorCompanion.agentWindow",
} as const;

export const STATUS_PORT_NAME = "nestor-companion-status";
export const TAB_GROUP_TITLE = "Nestor";

export type CompanionSettings = {
  /** What Nestor calls this browser; empty means the detected browser name. */
  readonly browserLabel: string;
  /** Which profile this is ("Work", "Personal"); empty means none. */
  readonly profileLabel: string;
  /** Open Nestor's tabs in their own window instead of a collapsed tab group. */
  readonly separateWindow: boolean;
  /** Mute the tabs Nestor opens. */
  readonly muteTabs: boolean;
};

export const DEFAULT_SETTINGS: CompanionSettings = {
  browserLabel: "",
  profileLabel: "",
  separateWindow: false,
  muteTabs: true,
};

const MAX_LABEL = 80;

export function cleanLabel(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL)
    : "";
}

export function decodeSettings(value: unknown): CompanionSettings {
  if (!isJsonObject(value)) return DEFAULT_SETTINGS;
  return {
    browserLabel: cleanLabel(value.browserLabel),
    profileLabel: cleanLabel(value.profileLabel),
    separateWindow:
      typeof value.separateWindow === "boolean"
        ? value.separateWindow
        : DEFAULT_SETTINGS.separateWindow,
    muteTabs:
      typeof value.muteTabs === "boolean"
        ? value.muteTabs
        : DEFAULT_SETTINGS.muteTabs,
  };
}

export function mergeSettings(
  current: CompanionSettings,
  patch: unknown,
): CompanionSettings {
  if (!isJsonObject(patch)) return current;
  return decodeSettings({ ...current, ...patch });
}

export type StoredCredential = {
  readonly browserId: string;
  readonly token: string;
  readonly browserName: string;
  readonly pairedAt: string;
};

export function decodeCredential(value: unknown): StoredCredential | undefined {
  if (!isJsonObject(value)) return undefined;
  const { browserId, token, browserName, pairedAt } = value;
  if (
    typeof browserId !== "string" ||
    browserId.length === 0 ||
    browserId.length > 200
  )
    return undefined;
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token))
    return undefined;
  return {
    browserId,
    token,
    browserName:
      typeof browserName === "string" ? browserName.slice(0, 160) : "",
    pairedAt: typeof pairedAt === "string" ? pairedAt : "",
  };
}

const MAX_OTHERS = 4;

export function decodeOthers(value: unknown): StoredCredential[] {
  if (!Array.isArray(value)) return [];
  return value
    .map(decodeCredential)
    .filter((item) => item !== undefined)
    .slice(0, MAX_OTHERS);
}

export function decodePendingCode(value: unknown): string | undefined {
  return normalizePairingCode(value);
}

export function decodeProvenPort(value: unknown): number | undefined {
  return isRelayPort(value) ? value : undefined;
}

export type ConnectionState =
  /** No Nestor relay answers on any of its ports. */
  | "searching"
  /** Nestor answers but this browser isn't paired and Nestor isn't waiting for a code. */
  | "unpaired"
  /** Nestor is showing a pairing code: enter it to pair. */
  | "waiting_to_pair"
  | "connecting"
  | "connected"
  /** Nestor speaks another protocol version: one side needs an update. */
  | "incompatible";

export type StatusError = { readonly code: string; readonly message: string };

export type CompanionStatus = {
  readonly state: ConnectionState;
  readonly port: number | null;
  readonly paired: boolean;
  readonly installWaiting: boolean;
  readonly browserId: string | null;
  /** The name Nestor confirmed for this browser. */
  readonly browserName: string | null;
  readonly detectedBrowser: string;
  readonly browserFamily: BrowserFamily | null;
  readonly relayVersion: string | null;
  readonly extensionVersion: string;
  readonly pendingCode: boolean;
  readonly activeTabs: number;
  readonly error: StatusError | null;
  readonly settings: CompanionSettings;
};

/** What the onboarding and settings pages ask the worker to do. */
export type PageCommand =
  | { readonly type: "pair"; readonly code: string }
  | { readonly type: "disconnect" }
  | { readonly type: "reconnect" }
  | { readonly type: "settings"; readonly patch: Partial<CompanionSettings> };

/** What the worker tells the pages. */
export type PageUpdate =
  | { readonly type: "status"; readonly status: CompanionStatus }
  | {
      readonly type: "pair.result";
      readonly ok: boolean;
      readonly message: string;
    };

export function decodePageCommand(value: unknown): PageCommand | undefined {
  if (!isJsonObject(value)) return undefined;
  if (value.type === "pair" && typeof value.code === "string")
    return { type: "pair", code: value.code };
  if (value.type === "disconnect" || value.type === "reconnect")
    return { type: value.type };
  if (value.type === "settings" && isJsonObject(value.patch))
    return {
      type: "settings",
      patch: value.patch as Partial<CompanionSettings>,
    };
  return undefined;
}

export function decodePageUpdate(value: unknown): PageUpdate | undefined {
  if (!isJsonObject(value)) return undefined;
  if (value.type === "status" && isJsonObject(value.status))
    return { type: "status", status: value.status as CompanionStatus };
  if (
    value.type === "pair.result" &&
    typeof value.ok === "boolean" &&
    typeof value.message === "string"
  )
    return { type: "pair.result", ok: value.ok, message: value.message };
  return undefined;
}

export function familyOrNull(value: unknown): BrowserFamily | null {
  return isBrowserFamily(value) ? value : null;
}
