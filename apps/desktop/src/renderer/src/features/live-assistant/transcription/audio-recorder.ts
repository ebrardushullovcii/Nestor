import type { LiveAudioChunkInput, LiveSpeaker } from "@nestor/contracts";
import workletUrl from "./speech-worklet?worker&url";

export type RecordedChunk = Omit<LiveAudioChunkInput, "sessionId">;

/** The person's microphone. */
export function openMicrophone(
  deviceId: string | null = null,
): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: true,
      noiseSuppression: true,
    },
  });
}

/** The call's audio, through display capture with loopback; the video is dropped. */
export async function openSystemAudio(): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    audio: true,
    video: true,
  });
  stream.getVideoTracks().forEach((track) => track.stop());
  if (stream.getAudioTracks().length === 0)
    throw new Error("This system did not share its audio.");
  return new MediaStream(stream.getAudioTracks());
}

interface RecordingOptions {
  heartbeat?: () => void;
  speaker: LiveSpeaker;
  send: (chunk: RecordedChunk) => void;
  onProblem: (error: unknown) => void;
}

/** One 96 ms, 16 kHz mono packet. The speech model decides where speech ends. */
interface PcmPacket {
  samples: Int16Array;
  endOfUtterance: boolean;
}

export function sendSamples(
  options: Pick<RecordingOptions, "speaker" | "send">,
  data: PcmPacket,
) {
  const now = Date.now();
  const ms = data.samples.length / 16;
  options.send({
    speaker: options.speaker,
    mimeType: "audio/pcm",
    bytes: new Uint8Array(
      data.samples.buffer,
      data.samples.byteOffset,
      data.samples.byteLength,
    ),
    startedAt: new Date(now - ms).toISOString(),
    endedAt: new Date(now).toISOString(),
    endOfUtterance: data.endOfUtterance,
  });
}

/** Continuous, mono capture on the audio thread, with no audible output. */
export function recordChunks(stream: MediaStream, options: RecordingOptions) {
  let complete: (() => void) | undefined;
  const context = new AudioContext({ sampleRate: 16_000 });
  let stopped = false;
  let pulse = performance.now();
  // Try the existing source immediately after a system audio interruption.
  // If it stays suspended the watchdog replaces just this recorder.
  context.onstatechange = () => {
    if (!stopped && node && context.state === "suspended")
      void context.resume().catch(() => undefined);
  };
  const watchdog = setInterval(() => {
    // A suspended processor cannot deliver frames. Let short OS interruptions
    // resolve, but keep the longer grace period for a busy running processor.
    const timeout = node && context.state === "suspended" ? 2000 : 8500;
    if (performance.now() - pulse > timeout)
      fail(new Error("Audio frames stopped."));
  }, 1000);
  let node: AudioWorkletNode | undefined;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(watchdog);
    context.onstatechange = null;
    complete?.();
    node?.port.close();
    node?.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
  };
  const fail = (error: unknown) => {
    if (stopped) return;
    stop();
    options.onProblem(error);
  };
  const start = async () => {
    await context.audioWorklet.addModule(workletUrl);
    if (stopped) return;
    node = new AudioWorkletNode(context, "live-speech", {
      channelCount: 1,
      channelCountMode: "explicit",
      numberOfOutputs: 0,
    });
    node.onprocessorerror = () => fail(new Error("Audio processing stopped."));
    node.port.onmessage = ({
      data,
    }: MessageEvent<PcmPacket | "finished" | "alive">) => {
      if (stopped) return;
      if (data === "finished") return stop();
      pulse = performance.now();
      if (data === "alive") return options.heartbeat?.();
      sendSamples(options, data);
    };
    context.createMediaStreamSource(stream).connect(node);
    await context.resume();
  };
  stream.getAudioTracks().forEach((track) => {
    track.onended = () => fail(new Error("Audio disconnected."));
  });
  void start().catch(fail);
  function finish() {
    if (!node || stopped) return stop();
    return new Promise<void>((resolve) => {
      // A suspended audio thread may never acknowledge the final packet.
      const timer = setTimeout(stop, 1000);
      complete = () => {
        clearTimeout(timer);
        resolve();
      };
      node!.port.postMessage("finish");
    });
  }
  return { stop, finish };
}
