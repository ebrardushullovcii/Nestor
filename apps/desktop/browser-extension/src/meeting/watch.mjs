/* global chrome, performance, document, MutationObserver, setTimeout, clearTimeout */
// Injected in the extension's isolated world only on a toolbar-selected document.
import { meetingDocument, aligned } from "./meeting-document.mjs";
import { participantAudio } from "./participant-audio.mjs";
import { inspectMeeting } from "./signals.mjs";
// Meet can leave the original document open with a plain Rejoin button.
function meetEnded() {
  if (document.location.hostname !== "meet.google.com") return false;
  const heading = document.querySelector("h1");
  return (
    !!heading?.getClientRects().length &&
    heading.textContent.trim() === "You left the meeting" &&
    !document.querySelector('[aria-label="Leave call" i]') &&
    [...document.querySelectorAll("button")].some(
      (el) => el.getClientRects().length && el.textContent.trim() === "Rejoin",
    )
  );
}

const port = chrome.runtime.connect({ name: "meeting-signals" });
const root = meetingDocument();
let release = () => {};
if (root && root !== document) {
  const stop = () => {
    release();
    port.disconnect();
  };
  root.defaultView.addEventListener("pagehide", stop, { once: true });
  port.onDisconnect.addListener(() =>
    root.defaultView?.removeEventListener("pagehide", stop),
  );
}
function watch(settings, revision) {
  const changed = new WeakSet();
  const audio =
    settings.participantAudio && settings.speakerNames
      ? participantAudio((data) => port.postMessage({ revision, data }))
      : undefined;
  const inspect = inspectMeeting(changed, root);
  let queued = false,
    last = 0,
    previous = "",
    timer;
  const ended =
    '[data-tid="call-ended"],[data-tid="rejoin-button"],[data-tid="anon-meeting-end-screen-rejoin-button"],[data-meeting-ended="true"],[aria-label="Rejoin meeting" i]';
  const enabled =
    settings.speakerNames ||
    settings.detectSharing ||
    settings.participants ||
    settings.meetingChat ||
    settings.cropPresentation;
  function read(force) {
    last = performance.now();
    const exit = root.querySelector(ended);
    if (
      (root !== document && meetingDocument() !== root) ||
      (exit?.getClientRects().length &&
        !exit.closest('[hidden],[aria-hidden="true"]')) ||
      meetEnded()
    ) {
      port.postMessage({ revision, ended: true });
      return;
    }
    if (!enabled) return;
    const { data, audioTiles } = inspect(settings);
    audio?.sync(audioTiles ?? []);
    const key = JSON.stringify(data);
    if (force || previous !== key) {
      port.postMessage({ revision, data });
      previous = key;
    }
  }
  const observer = new MutationObserver((records) => {
    if (settings.captionNames)
      for (const record of records) {
        const el =
          record.target.nodeType === 1
            ? record.target
            : record.target.parentElement;
        const row = el?.closest('[data-caption-row],[role="listitem"]');
        if (row && record.type !== "attributes") changed.add(row);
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
          ...(settings.visualSpeaker ? ["class", "style"] : []),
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
  read(true);
  return {
    tick: () => read(true),
    close: () => {
      audio?.close();
      observer.disconnect();
      clearTimeout(timer);
      delete globalThis.nestorMeetingView;
    },
  };
}
let tick;
port.onMessage.addListener(({ settings, revision }) => {
  if (!root) return port.disconnect();
  if (!settings) return tick?.();
  release();
  tick = undefined;
  if (settings.paused) return;
  const current = watch(settings, revision);
  release = current.close;
  tick = current.tick;
});
port.onDisconnect.addListener(() => release());
