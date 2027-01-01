import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, clipboard, safeStorage, shell } from "electron";
import {
  externalBrowserPreferenceOf,
  type CompanionLaunchResult,
} from "@nestor/contracts";
import { createPreferencesStore } from "@nestor/db/job-store";
import {
  getConfiguredDesktopUserDataDirectory,
  resolveDesktopUserDataDirectory,
} from "../../../setup/user-data-directory";
import { getJobStore } from "../../job-store";
import { readCompanionBuildInfoFromCandidates } from "./companion-build-info";
import { syncStableExtensionFolder } from "./companion-extension-sync";
import { placeOffer } from "./companion-offer";
import { CompanionRelay } from "./companion-relay";
import { CompanionStore } from "./companion-store";
import { detectBrowserProfiles } from "./companion-profiles";

function bundledExtensionFolder() {
  return app.isPackaged
    ? join(process.resourcesPath, "browser-extension")
    : join(app.getAppPath(), "browser-extension/dist");
}

function stableExtensionFolder() {
  return syncStableExtensionFolder(
    bundledExtensionFolder(),
    resolveDesktopUserDataDirectory(app),
  ).directory;
}

function extensionAvailable() {
  return existsSync(join(bundledExtensionFolder(), "manifest.json"));
}

function expectedExtensionBuildInfo() {
  const packaged = join(
    process.resourcesPath,
    "browser-extension",
    "build-info.json",
  );
  const dev = join(app.getAppPath(), "browser-extension/dist/build-info.json");
  return readCompanionBuildInfoFromCandidates(
    app.isPackaged ? [packaged] : [dev, packaged],
  );
}

export function revealExtensionFolder(): CompanionLaunchResult {
  if (!extensionAvailable())
    return {
      launched: false,
      detail: "The browser extension has not been built yet.",
    };
  try {
    // Highlighted in its parent, ready to be dragged onto the browser's
    // Extensions page. The parent is in a folder macOS hides.
    shell.showItemInFolder(stableExtensionFolder());
    return { launched: true, detail: "Opened the Nestor Companion folder." };
  } catch {
    /* Shell errors can include local paths. */
  }
  return {
    launched: false,
    detail: "Could not open the Nestor Companion folder.",
  };
}

export async function startDesktopCompanion() {
  const userDataDir = resolveDesktopUserDataDirectory(app);
  const { directory, usedFallback } = syncStableExtensionFolder(
    bundledExtensionFolder(),
    userDataDir,
  );
  // One left by a Nestor that was closed while pairing no longer works.
  if (!usedFallback) placeOffer(directory, null);
  const jobs = getJobStore();
  const { settings } = createPreferencesStore(jobs);
  const read = () =>
    externalBrowserPreferenceOf({
      externalBrowser: settings.read().externalBrowser ?? null,
    });
  let current = read();
  const relay = await new CompanionRelay({
    store: new CompanionStore(userDataDir, safeStorage),
    // A data folder of its own means a test or a copy, which no browser knows.
    personal: !getConfiguredDesktopUserDataDirectory(),
    preference: () => current,
    savePreference: (pref) => {
      settings.patch({
        fields: {
          "externalBrowser.mode": pref.mode,
          "externalBrowser.pinnedBrowserId": pref.pinnedBrowserId,
          "externalBrowser.preferredFamily": pref.preferredFamily,
          "externalBrowser.preferredProfileDirectory":
            pref.preferredProfileDirectory,
          "externalBrowser.preferredProfileLabel": pref.preferredProfileLabel,
        },
      });
      current = read();
    },
    profiles: detectBrowserProfiles,
    extensionAvailable,
    expectedBuildInfo: expectedExtensionBuildInfo,
    revealExtensionFolder,
    copyText: async (text) => clipboard.writeText(text),
    ...(usedFallback
      ? {}
      : { placeOffer: (offer) => placeOffer(directory, offer) }),
  }).start();
  const unsubscribe = jobs.onChange((change) => {
    if (change.cause !== "settings") return;
    current = read();
    relay.notify();
  });
  return { relay, unsubscribe };
}
