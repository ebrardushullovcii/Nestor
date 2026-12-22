// Injected in the extension's isolated world only on a toolbar-selected document.
import { meetingDocument, aligned } from "./meeting-document";
import { participantAudio } from "./participant-audio";
import { sharedFrame } from "./shared-frame";
import { provider } from "./protocol";
import { captionRow, inspectMeeting } from "./signals";
import type { FromWatcher, TabSettings, ToWatcher } from "./types";

// Meet can leave the original document open with a plain Rejoin button.
function meetEnded() {
  if (document.location.hostname !== "meet.google.com") return false;
  const heading = document.querySelector("h1");
  return (
    !!heading?.getClientRects().length &&
    (heading.textContent ?? "").trim() === "You left the meeting" &&
    !document.querySelector('[aria-label="Leave call" i]') &&
    [...document.querySelectorAll("button")].some(
      (el) =>
        el.getClientRects().length &&
        (el.textContent ?? "").trim() === "Rejoin",
    )
  );
}

const port = chrome.runtime.connect({ name: "meeting-signals" });
const post = (message: FromWatcher) => port.postMessage(message);
const root = meetingDocument();
let release = () => {};
if (root && root !== document) {
  const stop = () => {
    release();
    port.disconnect();
  };
  root.defaultView!.addEventListener("pagehide", stop, { once: true });
  port.onDisconnect.addListener(() =>
    root.defaultView?.removeEventListener("pagehide", stop),
  );
}
function watch(root: Document, settings: TabSettings, revision: number) {
  const changed = new WeakSet<Element>();
  const audio =
    settings.participantAudio && settings.speakerNames
      ? participantAudio((data) => post({ revision, data }))
      : undefined;
  const inspect = inspectMeeting(changed, root);
  let queued = false,
    last = 0,
    previous = "",
    timer: ReturnType<typeof setTimeout> | undefined;
  const ended =
    '[data-tid="call-ended"],[data-tid="rejoin-button"],[data-tid="anon-meeting-end-screen-rejoin-button"],[data-meeting-ended="true"],[aria-label="Rejoin meeting" i]';
  const enabled =
    settings.speakerNames ||
    settings.detectSharing ||
    settings.participants ||
    settings.meetingChat ||
    settings.cropPresentation;
  // Teams shows who is talking through the style of a ring.
  const voiceRings =
    settings.speakerNames && provider(root.location.href) === "Teams";
  function read(force: boolean) {
    last = performance.now();
    const exit = root.querySelector(ended);
    if (
      (root !== document && meetingDocument() !== root) ||
      (exit?.getClientRects().length &&
        !exit.closest('[hidden],[aria-hidden="true"]')) ||
      meetEnded()
    ) {
      post({ revision, ended: true });
      return;
    }
    if (!enabled) return;
    const { data, audioTiles } = inspect(settings);
    audio?.sync(audioTiles ?? []);
    const key = JSON.stringify(data);
    if (force || previous !== key) {
      post({ revision, data });
      previous = key;
    }
  }
  const observer = new MutationObserver((records) => {
    if (settings.captionNames)
      for (const record of records) {
        // Speaker animations send many attribute records. Only text and
        // node changes mark a caption row.
        if (record.type === "attributes") continue;
        const el =
          record.target.nodeType === 1
            ? (record.target as Element)
            : record.target.parentElement;
        const row = el?.closest(captionRow);
        if (row) changed.add(row);
      }
    if (queued) return;
    queued = true;
    const delay = Math.max(0, 120 - (performance.now() - last));
    if (delay)
      timer = setTimeout(() => {
        queued = false;
        read(false);
      }, delay);
    else {
      queued = false;
      read(false);
    }
  });
  observer.observe(root.documentElement, {
    subtree: true,
    childList: true,
    characterData: !!(settings.captionNames || settings.meetingChat),
    attributeFilter: enabled
      ? [
          "aria-label",
          "aria-hidden",
          "hidden",
          "data-is-speaking",
          "data-speaking",
          "data-active-speaker",
          "data-is-muted",
          "data-muted",
          "data-hand-raised",
          "data-video-off",
          "data-participant-name",
          "data-is-presentation",
          "data-tile-media-id",
          "data-stream-type",
          "data-type",
          "data-tid",
          ...(settings.visualSpeaker || voiceRings ? ["class", "style"] : []),
        ]
      : ["data-meeting-ended"],
  });
  globalThis.nestorMeetingView = () => {
    if (!settings.detectSharing && !settings.cropPresentation) return {};
    if (!aligned(root) || (root !== document && meetingDocument() !== root))
      return {};
    const { data, media } = inspect(settings);
    if (!data.labels.includes("Remote presenter is presenting")) return {};
    return { media, shareId: data.shareId };
  };
  globalThis.nestorSharedFrame = (request) => {
    const { data, video } = inspect({ ...settings, detectSharing: true });
    const shared = data.labels.includes("Remote presenter is presenting");
    return sharedFrame(shared ? video : undefined, request);
  };
  read(true);
  return {
    tick: () => read(true),
    close: () => {
      audio?.close();
      observer.disconnect();
      clearTimeout(timer);
      globalThis.nestorMeetingView = globalThis.nestorSharedFrame = undefined;
    },
  };
}
let tick: (() => void) | undefined;
port.onMessage.addListener((raw) => {
  const message = raw as ToWatcher;
  if (!root) return port.disconnect();
  if (!message.settings) return tick?.();
  release();
  tick = undefined;
  if (message.settings.paused) return;
  const current = watch(root, message.settings, message.revision);
  release = current.close;
  tick = current.tick;
});
port.onDisconnect.addListener(() => release());
