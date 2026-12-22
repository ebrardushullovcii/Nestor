import {
  LIVE_TAB_AUDIO,
  type LiveCaptionDelay,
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

// A live microphone never sends exact zeros, also not after noise suppression;
// a muted one does nothing else. Some noise removers mute between words too, so
// each time the sound comes back by itself, the next warning waits longer.
const MUTED = [20, 120, 600] as const;

function audible({ bytes, speaker }: LiveAudioChunkInput) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const floor = speaker === "me" ? 0 : HISS;
  for (let at = 0; at + 1 < bytes.byteLength; at += 2)
    if (Math.abs(data.getInt16(at, true)) > floor) return true;
  return false;
}

// Counted in ticks rather than clock time, so a sleeping or stalled computer
// is not mistaken for a source that stopped.
const newEar = () => ({
  reported: null as LiveSoundProblem | null,
  idle: 0,
  silent: 0,
  heard: false,
  /** Warnings about silence that ended with sound. */
  cameBack: 0,
});
type Ear = ReturnType<typeof newEar>;
type Application = LiveAssistantSettings["capture"]["application"];

function microphoneProblem(ear: Ear): LiveSoundProblem | null {
  if (ear.idle >= NO_PACKETS)
    return {
      state: "lost",
      message: "Nothing is arriving from your microphone.",
    };
  return ear.silent < (MUTED[ear.cameBack] ?? Infinity)
    ? null
    : {
        state: "muted",
        message: "Is your microphone muted? It sends no sound.",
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
  const source = chosen?.label ?? "the call";
  return heard
    ? { state: "quiet", message: "No sound from " + source + " for a while." }
    : { state: "silent", message: "No sound from " + source + " yet." };
}

const TRYING: LiveSoundProblem = {
  state: "reconnecting",
  message: "Opening the sound again.",
};

const problemsOf = (
  { capture }: LiveAssistantSettings,
  { me, them }: Record<LiveSpeaker, Ear>,
) => ({
  me: capture.microphone && (me.reported ?? microphoneProblem(me)),
  them:
    capture.systemAudio &&
    (them.reported ?? callProblem(them, capture.application)),
});

/** Watches both sources of a running call, so no window says "Listening" when nothing arrives. */
export function soundHealth(
  services: LiveServices,
  call: { session: () => LiveSession | null; ready: () => boolean },
) {
  const ears = { me: newEar(), them: newEar() };
  const attempts = { me: 0, them: 0 };
  const active = () => call.session()?.status === "active";
  let captions: LiveCaptionDelay | null = null;
  let current = snapshot();
  let timer: ReturnType<typeof setInterval> | undefined;

  function snapshot(): LiveSound {
    const on = active() && call.ready();
    const problems = on ? problemsOf(services.settings(), ears) : null;
    return {
      captions,
      me: { attempt: attempts.me, problem: problems?.me || null },
      them: { attempt: attempts.them, problem: problems?.them || null },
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
    /** How far the words are behind the sound. */
    delayed(next: LiveCaptionDelay | null) {
      captions = next;
      publish();
    },
    sourcesChanged(before: LiveAssistantSettings) {
      const change = audioChange(before, services.settings());
      if (change !== "none") restart(change === "all" ? SPEAKERS : ["me"]);
    },
    hear(chunk: LiveAudioChunkInput) {
      if (chunk.sessionId !== call.session()?.id) return;
      const ear = ears[chunk.speaker];
      ear.idle = 0;
      // A packet, silent or not, means the capture runs again and misses nothing.
      ear.reported = null;
      if (audible(chunk)) {
        if (current[chunk.speaker].problem?.state === "muted") ear.cameBack++;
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
