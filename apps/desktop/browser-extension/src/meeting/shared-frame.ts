import { frameMessage, type FrameRequest } from "./frame-image";
import type { FromOffscreen } from "./types";

/** A still slide can arrive only once a second. */
const NEW_FRAME_MS = 1600;

/**
 * The next frame of the shared screen as it arrives from the call, which goes
 * on while Chrome no longer draws the page. The video element keeps showing its
 * last picture when nothing arrives, so only a new frame proves it is current.
 */
async function nextFrame(video: HTMLVideoElement) {
  const [track] =
    (video.srcObject as MediaStream | null)?.getVideoTracks() ?? [];
  if (!track || track.muted || track.readyState !== "live") return;
  const reader = new MediaStreamTrackProcessor<VideoFrame>({
    track,
    maxBufferSize: 1,
  }).readable.getReader();
  const timeout = setTimeout(() => void reader.cancel(), NEW_FRAME_MS);
  try {
    return (await reader.read()).value;
  } finally {
    clearTimeout(timeout);
    void reader.cancel();
  }
}

/** With a request, its picture. Without one, only whether there would be one. */
export async function sharedFrame(
  video: HTMLVideoElement | undefined,
  request?: FrameRequest,
): Promise<FromOffscreen | boolean> {
  const frame = video && (await nextFrame(video));
  if (!frame) return false;
  try {
    const { displayWidth: width, displayHeight: height } = frame;
    if (!request) return true;
    return await frameMessage(frame, { width, height }, request);
  } finally {
    frame.close();
  }
}
