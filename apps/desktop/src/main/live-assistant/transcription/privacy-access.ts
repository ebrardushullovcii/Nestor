import type {
  LivePrivacyAccess,
  LivePrivacyPage,
  LiveSpeaker,
} from "@nestor/contracts";
import type { LiveAssistant } from "@nestor/live-assistant";
import { allSoundAccess } from "@nestor/os-integration";
import { app, shell, systemPreferences } from "electron";
import { audioHelper } from "../native-helpers";

/** Which side of a call each page lets in. */
const HEARS: Record<"microphone" | "screen", LiveSpeaker> = {
  microphone: "me",
  screen: "them",
};
/** After opening the settings, how often and for how long it looks whether they allowed it. */
const LOOK_MS = 1000;
const LOOKS = 600;

/**
 * All of a Mac's sound has a permission of its own, while one app's sound goes
 * with the screen. Only a helper can ask for it, so the last answer is kept.
 */
function createAllSound(
  core: Pick<LiveAssistant, "getState">,
  answered: () => void,
) {
  const chosen = () => {
    const { systemAudio, application } = core.getState().settings.capture;
    return process.platform === "darwin" && systemAudio && !application;
  };
  let was = chosen();
  let access = "";
  let asking = false;
  return {
    refused: () => access === "denied" && chosen(),
    /** The person switched to or from all of the computer's sound. */
    chosenAnew() {
      const before = was;
      was = chosen();
      return was !== before;
    },
    async ask() {
      const helper = audioHelper();
      if (asking || !helper || !chosen()) return;
      asking = true;
      try {
        access = await allSoundAccess(helper);
        answered();
      } catch (error) {
        console.error("[Call audio] The Mac didn't say.", error);
      } finally {
        asking = false;
      }
    },
  };
}

/** macOS reports a screen denial even before the first request. All-app audio
 * can also be denied separately while pictures still work. */
function readAccess(asked: boolean, audioRefused: boolean): LivePrivacyAccess {
  const mac = process.platform === "darwin";
  const screen = mac
    ? systemPreferences.getMediaAccessStatus("screen")
    : "not required";
  const recording = screen === "denied" && !asked ? "not-determined" : screen;
  return {
    microphone: systemPreferences.getMediaAccessStatus("microphone"),
    screen: recording === "granted" && audioRefused ? "denied" : recording,
    screenRecording: recording,
    accessibility: !mac
      ? "not required"
      : systemPreferences.isTrustedAccessibilityClient(false)
        ? "granted"
        : "denied",
  };
}

/** What this computer lets Nestor hear and see, the same in every window. */
export function createPrivacyAccess(
  core: Pick<
    LiveAssistant,
    "getState" | "updateSettings" | "retrySound" | "subscribe"
  >,
  tell: (access: LivePrivacyAccess) => void,
) {
  const allSound = createAllSound(core, () => compare());
  const read = () =>
    readAccess(!!core.getState().settings.soundAskedAt, allSound.refused());
  let last = read();
  let looking: ReturnType<typeof setInterval> | undefined;
  /** What was just allowed is heard at once, if the computer lets it without opening Nestor again. */
  const compare = () => {
    const before = last;
    last = read();
    if (JSON.stringify(last) !== JSON.stringify(before)) tell(last);
    const { session, sound } = core.getState();
    for (const page of ["microphone", "screen"] as const) {
      const allowed = last[page] === "granted" && before[page] !== "granted";
      const speaker = HEARS[page];
      const source = session && sound?.[speaker];
      // A Mac that refuses all of its sound only gives silence.
      if (allowed && source && (source.problem || !source.heard))
        core.retrySound(speaker);
    }
  };
  const check = () => {
    compare();
    void allSound.ask();
  };
  // The person comes back from the computer's question or its settings.
  app.on("browser-window-focus", check);
  // It can be taken away during a call, which nothing but the missing sound tells.
  const unsubscribe = core.subscribe((event) => {
    if (event.type === "settings" && allSound.chosenAnew()) check();
    if (event.type !== "sound") return;
    if (event.sound.me.problem ?? event.sound.them.problem) check();
  });
  void allSound.ask();
  return {
    read,
    check,
    /** The call's sound or a picture of it is being taken, which makes a Mac ask, once. */
    asked() {
      if (core.getState().settings.soundAskedAt) return;
      core.updateSettings({ soundAskedAt: new Date().toISOString() });
      check();
    },
    /** They allow it in another app, so no window of Nestor is told. */
    async open(page: LivePrivacyPage) {
      if (
        process.platform === "darwin" &&
        page === "microphone" &&
        systemPreferences.getMediaAccessStatus("microphone") ===
          "not-determined"
      ) {
        await systemPreferences.askForMediaAccess("microphone");
        check();
        return;
      }
      let looks = LOOKS;
      clearInterval(looking);
      looking = setInterval(() => {
        check();
        if (last[page] === "granted" || !--looks) clearInterval(looking);
      }, LOOK_MS);
      return openPrivacy(page);
    },
    close() {
      clearInterval(looking);
      unsubscribe();
      app.off("browser-window-focus", check);
    },
  };
}
export type PrivacyAccess = ReturnType<typeof createPrivacyAccess>;

const MAC = "x-apple.systempreferences:com.apple.preference.security?";
const PAGES: Record<LivePrivacyPage, { mac: string; windows: string }> = {
  accessibility: {
    mac: MAC + "Privacy_Accessibility",
    windows: "ms-settings:easeofaccess",
  },
  microphone: {
    mac: MAC + "Privacy_Microphone",
    windows: "ms-settings:privacy-microphone",
  },
  screen: {
    mac: MAC + "Privacy_ScreenCapture",
    windows: "ms-settings:privacy",
  },
};

const openPrivacy = (page: LivePrivacyPage) =>
  shell.openExternal(
    process.platform === "darwin" ? PAGES[page].mac : PAGES[page].windows,
  );
