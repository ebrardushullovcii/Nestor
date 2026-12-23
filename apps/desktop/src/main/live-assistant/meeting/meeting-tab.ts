import type {
  LiveMeetingDetails,
  LiveTabFailure,
  LiveTabResponse,
  LiveTabSettings,
} from "@nestor/contracts";
import type { TabLabels } from "./meeting-observer";
import { randomUUID } from "node:crypto";
import { NoPicture } from "./meeting-words";
import type { MeetingLink } from "./call-link";

function normalize(
  data: Extract<LiveTabResponse, { type: "signals" }>,
): TabLabels & LiveMeetingDetails {
  const {
    labels,
    captionName,
    other,
    mixed,
    chat,
    presenter,
    shareId,
    loading,
  } = data;
  return {
    labels,
    ...(captionName ? { captionName } : {}),
    ...(other ? { other } : {}),
    ...(mixed ? { mixed, activePair: data.activePair ?? [] } : {}),
    ...(chat ? { chat } : {}),
    ...(presenter ? { presenter } : {}),
    ...(shareId !== undefined ? { shareId } : {}),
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

type Frame = Extract<
  LiveTabResponse,
  { type: "image" | "unchanged" | "failed" }
>;
const isFrame = (data: LiveTabResponse): data is Frame =>
  data.type === "image" || data.type === "unchanged" || data.type === "failed";

type Kept = { id: string; bytes: Buffer };
/** A still view answers "unchanged", so the frame kept for it is reused. */
function readFrame(
  data: Frame,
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
  read: (signal: TabLabels & LiveMeetingDetails) => void,
) {
  if (wantsSignals(settings)) read(normalize(data));
}
function wantsSignals(settings: LiveTabSettings) {
  return (
    settings.speakerNames ||
    settings.detectSharing ||
    settings.meetingChat ||
    settings.cropPresentation
  );
}

/**
 * "Send only the shared screen" is a privacy choice, so its failures offer the
 * whole tab and never send it unasked. An older Companion gives no reason and
 * can't make that exception.
 */
function tabProblem(
  reason: LiveTabFailure | undefined,
  asked: { cropped: boolean; whole: boolean },
) {
  if (reason === "not-showing" || reason === "covered")
    return new NoPicture(`tab-${reason}`);
  if (asked.whole && !reason) return new NoPicture("tab-silent");
  const cropped = asked.cropped && !asked.whole;
  return new NoPicture(
    `tab-${reason ?? (cropped ? "no-presentation" : "no-frame")}`,
    cropped ? "whole-tab" : "reconnect",
  );
}

type TabView = Extract<LiveTabResponse, { type: "showing" }>;
interface TabEvents {
  read: (signal: TabLabels & LiveMeetingDetails) => void;
  audio: (samples: Float32Array) => void;
  track?: (name: string, samples: Float32Array) => void;
  showing: (state: TabView) => void;
  disconnected: () => void;
}

export function meetingTab(client: MeetingLink, events: TabEvents) {
  const samples = new WeakMap<Uint8Array, Uint8Array>();
  let settings: LiveTabSettings | undefined;
  let request:
    | {
        id: string;
        finish: (bytes?: Buffer, reason?: LiveTabFailure) => void;
      }
    | undefined;
  // The last shared-view frame kept. The tab skips encoding a still slide
  // again and answers "unchanged" for it.
  let kept: Kept | undefined;
  function receive(data: LiveTabResponse, current: LiveTabSettings) {
    if (data.type === "participantAudio")
      return readTrack(data, current, events.track);
    if (data.type === "audio") return events.audio(decodeAudio(data.pcm));
    if (data.type === "signals") return readSignal(data, current, events.read);
    if (!isFrame(data) || request?.id !== data.id) return;
    const frame = readFrame(data, kept, samples);
    kept = frame.kept;
    request.finish(
      frame.bytes,
      data.type === "failed" ? data.reason : undefined,
    );
  }
  client.listen((data) => {
    if (data.type === "closed") {
      request?.finish();
      events.disconnected();
    } else if (data.type === "showing") events.showing(data);
    else if (settings?.paused === false) receive(data, settings);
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
    capture({ sample, whole }: { sample: boolean; whole: boolean }) {
      return new Promise<Buffer>((resolve, reject) => {
        if (!settings || settings.paused || request)
          return reject(new Error("Check your meeting tab and try again."));
        const id = randomUUID();
        const cropped = !!settings.cropPresentation;
        const timer = setTimeout(() => finish(), 3500);
        function finish(bytes?: Buffer, reason?: LiveTabFailure) {
          clearTimeout(timer);
          request = undefined;
          if (bytes) resolve(bytes);
          else reject(tabProblem(reason, { cropped, whole }));
        }
        request = { id, finish };
        client.send({
          type: "capture",
          id,
          sample,
          reasons: true,
          ...(whole ? { whole } : {}),
          ...(sample && kept ? { since: kept.id } : {}),
        });
      });
    },
  };
}

/** Takes a picture that goes nowhere, before the tab takes the place of a window. */
export function tabWorks(client: MeetingLink, settings: LiveTabSettings) {
  const ignore = () => undefined;
  const tab = meetingTab(client, {
    read: ignore,
    audio: ignore,
    showing: ignore,
    disconnected: ignore,
  });
  tab.configure({ ...settings, paused: false });
  return tab.capture({ sample: false, whole: true }).then(
    () => true,
    () => false,
  );
}
