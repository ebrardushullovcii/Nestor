// Files Nestor writes into this extension's own folder. Chrome gives them to this extension only: a web page or
// another extension that asks for them is refused. Whoever can write there could already replace the extension.

import { normalizePairingCode } from "../shared/pairing";
import {
  currentExtensionBuildId,
  decodeFrame,
  type BrowserFamily,
  type JsonObject,
} from "../shared/protocol";
import { STORAGE } from "../shared/state";

async function read(name: string): Promise<JsonObject | undefined> {
  try {
    const response = await fetch(chrome.runtime.getURL(name), {
      cache: "no-store",
    });
    return decodeFrame(await response.text());
  } catch {
    // The usual case: no pairing is open, so there is no file.
    return undefined;
  }
}

/** The one-time code Nestor left while it waits for a browser, unless it waits for another kind of browser. */
export async function offeredCode(
  family: BrowserFamily,
): Promise<string | undefined> {
  const offer = await read("pairing.json");
  if (
    !offer ||
    (typeof offer.browserFamily === "string" && offer.browserFamily !== family)
  )
    return undefined;
  return normalizePairingCode(offer.code);
}

/**
 * Nestor updates this folder, and Chrome keeps running the old files until the extension reloads. True when it does
 * so now. One try per version, so a folder that never matches can't make it reload forever.
 */
export async function reloadIfUpdated(): Promise<boolean> {
  const running = currentExtensionBuildId();
  const onDisk = (await read("build-info.json"))?.buildId;
  if (!running || typeof onDisk !== "string" || onDisk === running)
    return false;
  const tried = (await chrome.storage.local.get(STORAGE.reloadedFor))[
    STORAGE.reloadedFor
  ];
  if (tried === onDisk) return false;
  await chrome.storage.local.set({ [STORAGE.reloadedFor]: onDisk });
  chrome.runtime.reload();
  return true;
}
