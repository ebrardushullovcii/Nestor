import type {
  CompanionLaunchProfileInput,
  CompanionLaunchResult,
  ExternalBrowserFamily,
} from "@nestor/contracts";
import type { ProfileDescriptor } from "../companion-profiles";
import type { RelayState } from "./relay-state";
import { relayStatus, getPinnedState } from "./status";
import { reconcilePinnedBrowser } from "./pinned-browser";

export async function refreshProfiles(relay: RelayState) {
  if (!relay.options.profiles) return;
  const profiles = await relay.options.profiles();
  relay.profiles = new Map(profiles.map((item) => [item.profile.key, item]));
}

export function resolveLaunchTarget(
  relay: RelayState,
  browserId: string,
): { family: ExternalBrowserFamily; profileDirectory: string } | null {
  const browser = relay.store.get(browserId)?.browser;
  if (!browser || browser.id !== browserId) return null;
  if (browser.browserFamily && browser.profileDirectory) {
    return {
      family: browser.browserFamily,
      profileDirectory: browser.profileDirectory,
    };
  }
  const preference = relay.options.preference();
  if (
    preference.pinnedBrowserId === browserId &&
    preference.preferredFamily &&
    preference.preferredProfileDirectory &&
    (!browser.browserFamily ||
      browser.browserFamily === preference.preferredFamily) &&
    (!browser.profileDirectory ||
      browser.profileDirectory === preference.preferredProfileDirectory)
  ) {
    return {
      family: preference.preferredFamily,
      profileDirectory: preference.preferredProfileDirectory,
    };
  }
  return null;
}

export function findProfileDescriptor(
  relay: RelayState,
  target: { family: ExternalBrowserFamily; profileDirectory: string } | null,
): ProfileDescriptor | undefined {
  if (!target) return undefined;
  for (const descriptor of relay.profiles.values()) {
    if (
      descriptor.profile.family === target.family &&
      descriptor.profile.profileDirectory === target.profileDirectory
    )
      return descriptor;
  }
  return undefined;
}

export async function freshStatus(relay: RelayState) {
  reconcilePinnedBrowser(relay);
  await refreshProfiles(relay);
  return relayStatus(relay);
}

export async function startPairing(relay: RelayState, key?: string | null) {
  if (key && !relay.profiles.has(key) && relay.options.profiles)
    await refreshProfiles(relay);
  const target = key ? relay.profiles.get(key)?.profile : null;
  if (target === undefined)
    throw new Error("Refresh the available browser profiles.");
  await relay.auth.start(target);
  return relayStatus(relay);
}

export function cancelPairing(relay: RelayState) {
  relay.auth.cancel();
  return relayStatus(relay);
}

export async function launchProfile(
  relay: RelayState,
  input: CompanionLaunchProfileInput,
): Promise<CompanionLaunchResult> {
  if (!relay.profiles.size) await refreshProfiles(relay);
  const id = input.browserId ?? getPinnedState(relay).pinnedBrowserId;
  if (
    input.openExtensionsPage &&
    !input.profileKey &&
    id &&
    (await openInExtension(relay, id))
  )
    return { launched: true, detail: "Opened the extensions page." };
  const descriptor = input.profileKey
    ? relay.profiles.get(input.profileKey)
    : findProfileDescriptor(relay, id ? resolveLaunchTarget(relay, id) : null);
  if (!descriptor)
    return {
      launched: false,
      detail: "Select an installed browser profile.",
    };
  const result = await relay.launch(descriptor, { background: false });
  const { copyText } = relay.options;
  if (!input.openExtensionsPage || !result.launched || !copyText) return result;
  const copiedAddress = extensionsPage(descriptor.profile.family);
  await copyText(copiedAddress);
  return { ...result, copiedAddress };
}

const extensionsPage = (family: ExternalBrowserFamily | null | undefined) =>
  family === "edge" ? "edge://extensions" : "chrome://extensions";

/**
 * Chrome and Edge open an empty tab when another program asks for their
 * extensions page. Only an extension that runs there can open it.
 */
async function openInExtension(relay: RelayState, browserId: string) {
  const connection = relay.connections.get(browserId);
  if (!connection) return false;
  try {
    const { tabId } = await connection.request("tabs.create", {
      url: extensionsPage(relay.store.get(browserId)?.browser.browserFamily),
      personalHandoff: true,
      muted: false,
      group: false,
      separateWindow: false,
    });
    await connection.request("tabs.focus", { tabId });
    return true;
  } catch {
    return false;
  }
}

export function revealExtensionFolder(
  relay: RelayState,
): Promise<CompanionLaunchResult> {
  return Promise.resolve(
    relay.options.revealExtensionFolder?.() ?? {
      launched: false,
      detail: "The extension is unavailable.",
    },
  );
}
