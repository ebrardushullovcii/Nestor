import type {
  LiveMeetingDetails,
  LiveTabResponse,
  LiveTabSettings,
} from "@nestor/contracts";
import type { MeetingLabels } from "@nestor/os-integration";
import { randomUUID } from "node:crypto";
import type { MeetingLink } from "./tab-pairing";

function normalize(
  data: Extract<LiveTabResponse, { type: "signals" }>,
): MeetingLabels & LiveMeetingDetails {
  const {
    labels,
    captionName,
    borderName,
    mixed,
    people,
    chat,
    presenter,
    shareId,
    resolution,
    loading,
  } = data;
  return {
    labels,
    ...(captionName ? { captionName } : {}),
    ...(borderName ? { borderName } : {}),
    ...(mixed ? { mixed, activePair: data.activePair ?? [] } : {}),
    ...(people ? { people } : {}),
    ...(chat ? { chat } : {}),
    ...(presenter ? { presenter } : {}),
    ...(shareId !== undefined ? { shareId } : {}),
    ...(resolution ? { resolution } : {}),
    ...(loading ? { loading } : {}),
  };
}
function decodeAudio(data: string) {
  const pcm = Buffer.from(data, "base64");
  const samples = new Float32Array(pcm.byteLength / 2);
  for (let i = 0; i < samples.length; ++i)
    samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return samples;
}

function jpeg(
  data: string,
  encoded: string | undefined,
  samples: WeakMap<Uint8Array, Uint8Array>,
) {
  if (!data.startsWith("/9j/") || data.length % 4 !== 0) return;
  const bytes = Buffer.from(data, "base64");
  if (
    bytes.length > 5 * 1024 * 1024 ||
    bytes.at(-2) !== 255 ||
    bytes.at(-1) !== 217
  )
    return;
  if (encoded) {
    const sample = Buffer.from(encoded, "base64");
    if (sample.length === 160 * 96) samples.set(bytes, sample);
  }
  return bytes;
}

type Kept = { id: string; bytes: Buffer };
/** A still view answers "unchanged", so the frame kept for it is reused. */
function readFrame(
  data: Extract<LiveTabResponse, { type: "image" | "unchanged" | "failed" }>,
  kept: Kept | undefined,
  samples: WeakMap<Uint8Array, Uint8Array>,
): { bytes?: Buffer | undefined; kept: Kept | undefined } {
  if (data.type === "unchanged") return { bytes: kept?.bytes, kept };
  if (data.type !== "image") return { kept };
  const bytes = jpeg(data.jpeg, data.sample, samples);
  return { bytes, kept: bytes && data.sample ? { id: data.id, bytes } : kept };
}

function readTrack(
  data: Extract<LiveTabResponse, { type: "participantAudio" }>,
  settings: LiveTabSettings,
  receive?: (name: string, samples: Float32Array) => void,
) {
  if (settings.participantAudio && settings.speakerNames)
    receive?.(data.name, decodeAudio(data.pcm));
}
function readSignal(
  data: Extract<LiveTabResponse, { type: "signals" }>,
  settings: LiveTabSettings,
  read: (signal: MeetingLabels & LiveMeetingDetails) => void,
) {
  if (wantsSignals(settings)) read(normalize(data));
}
function wantsSignals(settings: LiveTabSettings) {
  return (
    settings.speakerNames ||
    settings.detectSharing ||
    settings.meetingChat ||
    settings.participants ||
    settings.cropPresentation
  );
}

export function meetingTab(
  client: MeetingLink,
  events: {
    read: (signal: MeetingLabels & LiveMeetingDetails) => void;
    audio: (samples: Float32Array) => void;
    track?: (name: string, samples: Float32Array) => void;
    disconnected: () => void;
  },
) {
  const samples = new WeakMap<Uint8Array, Uint8Array>();
  let settings: LiveTabSettings | undefined;
  let request: { id: string; finish: (bytes?: Buffer) => void } | undefined;
  // The last shared-view frame kept. The tab skips encoding a still slide
  // again and answers "unchanged" for it.
  let kept: Kept | undefined;
  client.listen((data) => {
    if (data.type === "closed") {
      request?.finish();
      events.disconnected();
      return;
    }
    if (settings?.paused !== false || data.type === "connected") return;
    if (data.type === "participantAudio") {
      readTrack(data, settings, events.track);
      return;
    }
    if (data.type === "audio") return events.audio(decodeAudio(data.pcm));
    if (data.type === "signals") {
      readSignal(data, settings, events.read);
    } else if (request?.id === data.id) {
      const frame = readFrame(data, kept, samples);
      kept = frame.kept;
      request.finish(frame.bytes);
    }
  });
  return {
    close() {
      request?.finish();
      kept = undefined;
      client.close();
    },
    configure(next: LiveTabSettings) {
      request?.finish();
      kept = undefined;

      settings = next;
      client.send({ type: "settings", ...next });
    },
    sampleFor: (bytes: Uint8Array) => samples.get(bytes),
    capture(sample = false) {
      return new Promise<Buffer>((resolve, reject) => {
        if (!settings || settings.paused || request)
          return reject(new Error("Check your meeting tab and try again."));
        const id = randomUUID();
        const timer = setTimeout(() => finish(), 3500);
        function finish(bytes?: Buffer) {
          clearTimeout(timer);
          request = undefined;
          if (bytes) resolve(bytes);
          else
            reject(new Error("No image from the meeting tab. Nothing sent."));
        }
        request = { id, finish };
        client.send({
          type: "capture",
          id,
          sample,
          ...(sample && kept ? { since: kept.id } : {}),
        });
      });
    },
  };
}
