import {
  LIVE_TAB_AUDIO,
  LiveSoundReportSchema,
  type LiveAssistantSettings,
  type LiveAudioChunkInput,
  type LiveSession,
  type LiveSound,
  type LiveSoundProblem,
  type LiveSoundReport,
  type LiveSpeaker,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import { audioChange } from "../settings/apply-settings-patch";

const SPEAKERS = ["me", "them"] as const;
// Seconds. Recorders send ten packets a second, also while nobody speaks.
const NO_PACKETS = 6;
const NOTHING_YET = 60;
const NOTHING_LATELY = 180;
/** Muted calls send exact zeros; the quietest real line hisses above this. */
const HISS = 8;

function audible({ bytes }: LiveAudioChunkInput) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0; at + 1 < bytes.byteLength; at += 16)
    if (Math.abs(data.getInt16(at, true)) > HISS) return true;
  return false;
}

// Counted in ticks rather than clock time, so a sleeping or stalled computer
// is not mistaken for a source that stopped.
const newEar = () => ({
  reported: null as LiveSoundProblem | null,
  idle: 0,
  silent: 0,
  heard: false,
});
type Ear = ReturnType<typeof newEar>;
type Application = LiveAssistantSettings["capture"]["application"];

function microphoneProblem({ idle }: Ear): LiveSoundProblem | null {
  // Noise suppression makes a quiet microphone silent, so silence says nothing here.
  return idle < NO_PACKETS
    ? null
    : {
        state: "lost",
        message: "Nothing is arriving from your microphone.",
      };
}

function callProblem(
  { idle, silent, heard }: Ear,
  chosen: Application,
): LiveSoundProblem | null {
  // Windows sends nothing at all while a chosen app is quiet.
  const steady = !chosen || chosen.id === LIVE_TAB_AUDIO.id;
  if (steady && idle >= NO_PACKETS)
    return { state: "lost", message: "Nothing is arriving from the call." };
  if (silent < (heard ? NOTHING_LATELY : NOTHING_YET)) return null;
  const message = "No sound from " + (chosen?.label ?? "the call");
  return {
    state: "silent",
    message: message + (heard ? " for a few minutes." : " yet."),
  };
}

const TRYING: LiveSoundProblem = {
  state: "reconnecting",
  message: "Opening the sound again.",
};

/** Watches both sources of a running call, so no window says "Listening" when nothing arrives. */
export function soundHealth(
  services: LiveServices,
  call: { session: () => LiveSession | null; ready: () => boolean },
) {
  const ears = { me: newEar(), them: newEar() };
  const attempts = { me: 0, them: 0 };
  const active = () => call.session()?.status === "active";
  let current = snapshot();
  let timer: ReturnType<typeof setInterval> | undefined;

  function snapshot(): LiveSound {
    const { capture } = services.settings();
    const { me, them } = ears;
    const on = active() && call.ready();
    const problem = {
      me: on && capture.microphone && (me.reported ?? microphoneProblem(me)),
      them:
        on &&
        capture.systemAudio &&
        (them.reported ?? callProblem(them, capture.application)),
    };
    return {
      me: { attempt: attempts.me, problem: problem.me || null },
      them: { attempt: attempts.them, problem: problem.them || null },
    };
  }
  function publish() {
    const next = snapshot();
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    current = next;
    services.emit({ type: "sound", sound: next });
  }
  function tick() {
    if (!active()) return restart();
    for (const speaker of SPEAKERS) {
      ears[speaker].idle++;
      ears[speaker].silent++;
    }
    publish();
  }
  /** The call started, paused or resumed, or a source changed. */
  function restart(speakers: readonly LiveSpeaker[] = SPEAKERS) {
    for (const speaker of speakers) ears[speaker] = newEar();
    clearInterval(timer);
    timer = active() ? setInterval(tick, 1000) : undefined;
    publish();
  }
  return {
    current: () => current,
    restart: () => restart(),
    sourcesChanged(before: LiveAssistantSettings) {
      const change = audioChange(before, services.settings());
      if (change !== "none") restart(change === "all" ? SPEAKERS : ["me"]);
    },
    hear(chunk: LiveAudioChunkInput) {
      if (chunk.sessionId !== call.session()?.id) return;
      const ear = ears[chunk.speaker];
      ear.idle = 0;
      // Only sound that really arrives makes it healthy again.
      ear.reported = null;
      if (audible(chunk)) {
        ear.silent = 0;
        ear.heard = true;
      }
      if (current[chunk.speaker].problem) publish();
    },
    report(input: LiveSoundReport) {
      const { sessionId, speaker, problem } =
        LiveSoundReportSchema.parse(input);
      if (sessionId !== call.session()?.id) return;
      ears[speaker].reported = problem;
      publish();
    },
    retry(speaker: LiveSpeaker) {
      attempts[speaker]++;
      restart([speaker]);
      ears[speaker].reported = { ...TRYING };
      publish();
    },
  };
}
