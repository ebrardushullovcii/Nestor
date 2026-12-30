import { useState } from "react";
import type {
  externalBrowserPreferenceOf,
  CompanionPairedBrowser,
} from "@nestor/contracts";

import { profileOptionLabel } from "./settings-external-browser-parts";

import type { DetectedExternalBrowserProfile } from "@nestor/contracts";

import type {
  BrowserConnection,
  SaveBrowserPreference,
} from "./use-browser-connection";

export function useBrowserProfileSelection(
  saved: ReturnType<typeof externalBrowserPreferenceOf>,
  connection: BrowserConnection,
  save: SaveBrowserPreference,
) {
  const { companion, status, setStatus, setFeedback, setBusy } = connection;
  const [profileKey, setProfileKey] = useState<string>("");
  const detected = status?.detectedProfiles ?? [];
  const savedProfile = detected.find(
    (profile) =>
      profile.family === saved.preferredFamily &&
      profile.profileDirectory === saved.preferredProfileDirectory,
  );
  const paired = status?.pairedBrowsers ?? [];
  const pinnedId =
    status !== null ? status.pinnedBrowserId : saved.pinnedBrowserId;
  const pinned = paired.find((browser) => browser.id === pinnedId);
  // Only use a sole-browser fallback for default profile-dropdown preselection;
  // never mask an unpinned/orphaned browser as "Connected" or "In use".
  const profileHintBrowser =
    pinned ?? (paired.length === 1 ? paired[0] : undefined);

  const matchedPinnedProfile = matchBrowserProfile(
    detected,
    profileHintBrowser,
  );
  const fallbackDetectedProfile =
    detected.find((profile) => profile.isDefaultSystemBrowser) ?? detected[0];
  const selectedProfile =
    detected.find((profile) => profile.key === profileKey) ??
    savedProfile ??
    matchedPinnedProfile ??
    fallbackDetectedProfile;
  const pairing = status?.pairing ?? null;
  const pin = async (browser: CompanionPairedBrowser, quiet = false) => {
    if (!companion) return;
    setBusy(`pin:${browser.id}`);
    try {
      setStatus(await companion.pinBrowser({ browserId: browser.id }));
      const ok = await save({ pinnedBrowserId: browser.id });
      if (!quiet || !ok) {
        setFeedback(
          ok
            ? { tone: "positive", text: `Nestor will use ${browser.name}.` }
            : { tone: "danger", text: "That choice was not saved. Try again." },
        );
      }
    } catch {
      setFeedback({
        tone: "danger",
        text: `Couldn't switch to ${browser.name}. Try again.`,
      });
    } finally {
      setBusy(null);
    }
  };

  const chooseProfile = async (key: string) => {
    const profile = detected.find((candidate) => candidate.key === key);
    if (!profile) return;
    setProfileKey(key);
    const ok = await save({
      preferredFamily: profile.family,
      preferredProfileDirectory: profile.profileDirectory,
      preferredProfileLabel: profileOptionLabel(profile),
    });
    setFeedback(
      ok
        ? null
        : {
            tone: "danger",
            text: "That browser choice was not saved. Pick it again.",
          },
    );
  };

  const pinnedOnline = Boolean(pinned && status?.pinnedBrowserOnline);
  return {
    detected,
    selectedProfile,
    paired,
    pinned,
    pinnedId,
    pinnedOnline,
    pairing,
    pin,
    chooseProfile,
  };
}

function matchBrowserProfile(
  detected: readonly DetectedExternalBrowserProfile[],
  profileHintBrowser: CompanionPairedBrowser | undefined,
) {
  return profileHintBrowser
    ? (detected.find(
        (profile) =>
          profileHintBrowser.browserFamily !== null &&
          profile.family === profileHintBrowser.browserFamily &&
          profileHintBrowser.profileDirectory !== null &&
          profile.profileDirectory === profileHintBrowser.profileDirectory,
      ) ??
        detected.find(
          (profile) =>
            profileHintBrowser.browserFamily !== null &&
            profile.family === profileHintBrowser.browserFamily,
        ) ??
        detected.find((profile) =>
          profileHintBrowser.name
            .toLowerCase()
            .includes(profile.browserLabel.toLowerCase()),
        ))
    : undefined;
}
export type BrowserProfileSelection = ReturnType<
  typeof useBrowserProfileSelection
>;
