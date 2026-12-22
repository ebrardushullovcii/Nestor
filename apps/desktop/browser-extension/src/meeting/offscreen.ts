import { tabAudio, type TabAudio } from "./tab-audio";
import type { FrameReply, FrameRequest } from "./frame-image";
import type { FromOffscreen, ToOffscreen } from "./types";

let audio: TabAudio | undefined;

const port = chrome.runtime.connect({ name: "meeting-video" });
let stream: MediaStream | undefined;
let closed = false;
let paused = true;

let generation = 0;

const encoder = new Worker("frame-worker.js", { type: "module" });

/** Hands the frame over; the worker closes it. */
function encoded(frame: VideoFrame, request: FrameRequest) {
  return new Promise<FrameReply>((resolve) => {
    const failed = () => done({ type: "failed", id: request.id });
    const answer = ({ data }: MessageEvent<FrameReply>) => {
      if (data.id === request.id) done(data);
    };
    function done(reply: FrameReply) {
      encoder.removeEventListener("message", answer);
      encoder.removeEventListener("error", failed);
      resolve(reply);
    }
    encoder.addEventListener("message", answer);
    encoder.addEventListener("error", failed);
    encoder.postMessage({ frame, request }, [frame]);
  });
}

function post(message: FromOffscreen) {
  port.postMessage(message);
}

function stop() {
  if (closed) return;
  closed = true;
  generation++;
  audio?.close();
  stream?.getTracks().forEach((track) => track.stop());
  port.disconnect();
  window.close();
}

function idle() {
  generation++;
  const track = stream?.getVideoTracks()[0];
  if (track) track.enabled = false;
}

function setPaused(value: boolean) {
  paused = value;
  audio?.pause(paused);
  if (paused) idle();
}

// Chromium opens a tabCapture stream id only through its legacy
// `mandatory` constraints, which the DOM types do not describe.
const tabSource = (mandatory: Record<string, string | number>) =>
  ({ mandatory }) as MediaTrackConstraints;

async function start(id: string, withAudio: boolean) {
  const input = await navigator.mediaDevices.getUserMedia({
    audio: withAudio
      ? tabSource({ chromeMediaSource: "tab", chromeMediaSourceId: id })
      : false,
    video: tabSource({
      chromeMediaSource: "tab",
      chromeMediaSourceId: id,
      // Re-enabling a background tab can take two frame intervals.
      // Only enable the track for the duration of one request.
      maxFrameRate: 5,
      // A maximum alone makes Chromium pad Retina tabs to 16:9.
      // Allow variable frame sizes so the crop matches the page after resize.
      minWidth: 2,
      minHeight: 2,
      maxWidth: 1920,
      maxHeight: 1080,
    }),
  });
  if (closed) {
    input.getTracks().forEach((track) => track.stop());
    return;
  }
  stream = input;
  const track = input.getVideoTracks()[0]!;
  track.addEventListener("ended", stop);

  if (withAudio) {
    input.getAudioTracks()[0]!.addEventListener("ended", stop);
    audio = await tabAudio(
      input,
      (packet) => {
        if (!paused && !closed) post(packet);
      },
      stop,
    );
    if (closed) return audio.close();
  }
  idle();
  post({ type: "ready" });
}

// A hidden offscreen document does not always receive compositor callbacks.
// Read from the re-enabled track itself. Discard black placeholder frames.
async function freshFrame(track: MediaStreamTrack, revision: number) {
  const reader = new MediaStreamTrackProcessor<VideoFrame>({
    track,
    maxBufferSize: 1,
  }).readable.getReader();
  const timeout = setTimeout(() => void reader.cancel(), 1700);
  const probe = document.createElement("canvas");
  probe.width = 24;
  probe.height = 16;
  const ctx = probe.getContext("2d", {
    willReadFrequently: true,
    alpha: false,
  })!;
  try {
    while (!closed && revision === generation) {
      const { value, done } = await reader.read();
      if (done) return;
      ctx.drawImage(value, 0, 0, 24, 16);
      const pixels = ctx.getImageData(0, 0, 24, 16).data;
      if (pixels.some((v, i) => i % 4 !== 3 && v > 5)) return value;
      value.close();
    }
  } finally {
    clearTimeout(timeout);
    await reader.cancel();
  }
}

async function screenshot(request: FrameRequest) {
  const { id } = request;
  const revision = ++generation;
  const track = stream?.getVideoTracks()[0];
  if (!track || paused) return post({ type: "failed", id });
  track.enabled = true;
  let frame: VideoFrame | undefined;
  try {
    frame = await freshFrame(track, revision);
    if (closed || revision !== generation) return;
    const width = frame?.displayWidth,
      height = frame?.displayHeight;
    if (
      !frame ||
      paused ||
      !width ||
      !height ||
      track.readyState !== "live" ||
      track.muted
    ) {
      post({ type: "failed", id });
      return;
    }
    const message = await encoded(frame, request);
    if (!closed) post(message);
  } finally {
    frame?.close();
    if (revision === generation) idle();
  }
}

port.onDisconnect.addListener(stop);
port.onMessage.addListener((raw) => {
  const message = raw as ToOffscreen;
  switch (message.type) {
    case "start":
      void start(message.streamId, message.audio).catch(stop);
      break;
    case "pause":
      setPaused(message.paused);
      break;
    case "capture":
      void screenshot(message).catch(stop);
      break;
    case "stop":
      stop();
      break;
  }
});
