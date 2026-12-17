import { existsSync } from "node:fs";
import { join } from "node:path";
import { app, safeStorage, shell } from "electron";
import {
  externalBrowserPreferenceOf,
  type CompanionLaunchResult,
} from "@nestor/contracts";
import { createPreferencesStore } from "@nestor/db/job-store";
import { resolveDesktopUserDataDirectory } from "../../../setup/user-data-directory";
import { getJobStore } from "../../job-store";
import { readCompanionBuildInfoFromCandidates } from "./companion-build-info";
import { syncStableExtensionFolder } from "./companion-extension-sync";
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

export async function revealExtensionFolder(): Promise<CompanionLaunchResult> {
  if (!extensionAvailable())
    return {
      launched: false,
      detail: "The browser extension has not been built yet.",
    };
  try {
    if (!(await shell.openPath(stableExtensionFolder())))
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
  syncStableExtensionFolder(bundledExtensionFolder(), userDataDir);
  const jobs = getJobStore();
  const { settings } = createPreferencesStore(jobs);
  const read = () =>
    externalBrowserPreferenceOf({
      externalBrowser: settings.read().externalBrowser ?? null,
    });
  let current = read();
  const relay = await new CompanionRelay({
    store: new CompanionStore(userDataDir, safeStorage),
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
  }).start();
  const unsubscribe = jobs.onChange((change) => {
    if (change.cause !== "settings") return;
    current = read();
    relay.notify();
  });
  return { relay, unsubscribe };
}
