import { tabAudio, type TabAudio } from "./tab-audio";
import type { Crop, FromOffscreen, ToOffscreen } from "./types";

let audio: TabAudio | undefined;

const port = chrome.runtime.connect({ name: "meeting-video" });
let stream: MediaStream | undefined;
let closed = false;
let paused = true;

let generation = 0;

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

// Sample the same canvas before it is released. This avoids decoding a full
// second copy of each shared tab frame in the desktop main process.
function luminance(frame: HTMLCanvasElement, width = 160, height = 96) {
  const thumb = document.createElement("canvas");
  thumb.width = width;
  thumb.height = height;
  try {
    const ctx = thumb.getContext("2d", {
      alpha: false,
      willReadFrequently: true,
    })!;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(frame, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const gray = new Uint8Array(width * height);
    for (let i = 0; i < gray.length; i++) {
      const offset = i * 4;
      gray[i] =
        (pixels[offset]! + 2 * pixels[offset + 1]! + pixels[offset + 2]!) >> 2;
    }
    return gray;
  } finally {
    thumb.width = thumb.height = 0;
  }
}

// The last frame the app received, so a still view is not encoded again.
let sent:
  | { id: string; width: number; height: number; print: Uint8Array }
  | undefined;

// Only video noise counts as unchanged. A typed word or a moved pointer is a
// new frame. The app decides separately whether it is a new slide.
function unchanged(a: Uint8Array, b: Uint8Array) {
  for (let i = 0; i < a.length; i++)
    if (Math.abs(a[i]! - b[i]!) > 6) return false;
  return true;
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

async function screenshot(
  id: string,
  sample: true | undefined,
  since: string | undefined,
  crop: Crop | undefined,
) {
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
    if (crop && Math.abs(crop.aspect - width / height) > 0.02)
      return post({ type: "failed", id });
    const [left, top, right, bottom] = crop?.box ?? [0, 0, 1, 1];
    const w = (right - left) * width,
      h = (bottom - top) * height;
    const canvas = document.createElement("canvas");
    const scale = Math.min(
      1,
      1920 / Math.max(w, h),
      crop ? Math.max(crop.width / w, crop.height / h) : 1,
    );
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    try {
      canvas
        .getContext("2d", { alpha: false })!
        .drawImage(
          frame,
          left * width,
          top * height,
          w,
          h,
          0,
          0,
          canvas.width,
          canvas.height,
        );
      const print = sample ? luminance(canvas, 320, 192) : undefined;
      const size = { width: canvas.width, height: canvas.height };
      if (
        print &&
        since &&
        sent?.id === since &&
        sent.width === size.width &&
        sent.height === size.height &&
        unchanged(sent.print, print)
      )
        return post({ type: "unchanged", id });
      const jpeg = canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
      if (!jpeg || jpeg.length > 5_000_000) throw new Error();
      const gray = sample ? luminance(canvas) : undefined;
      sent = print ? { id, ...size, print } : undefined;
      post({
        type: "image",
        id,
        jpeg,
        ...(gray ? { sample: btoa(String.fromCharCode(...gray)) } : {}),
      });
    } catch {
      post({ type: "failed", id });
    } finally {
      canvas.width = canvas.height = 0;
    }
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
      void screenshot(
        message.id,
        message.sample,
        message.since,
        message.crop,
      ).catch(stop);
      break;
    case "stop":
      stop();
      break;
  }
});
