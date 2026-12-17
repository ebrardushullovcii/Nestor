import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { LiveServices } from "../live-services";

/** Something they said from start to pause: one or more of their lines. */
export interface Utterance {
  readonly utteranceId: string;
  readonly text: string;
  readonly startedAt?: string;
  readonly heardAt: string;
  readonly speakerName?: string;
  readonly mixed?: boolean;
}

// Recognition and network queues can delay either result independently.
export function speechGapMs(previous: Utterance, next: Utterance) {
  return Math.max(
    0,
    Date.parse(next.startedAt ?? next.heardAt) - Date.parse(previous.heardAt),
  );
}

type Speaker = ReturnType<NonNullable<LiveServices["meeting"]>["speaker"]>;

function mergeSpeaker(current: Speaker, next: Speaker) {
  if (!next) return current;
  return current && current !== next ? ({ mixed: true } as const) : next;
}
function attribution(speaker: Speaker) {
  return typeof speaker === "string" ? { speakerName: speaker } : speaker;
}

interface UtteranceGrouper {
  readonly identify: () => string;
  readonly drain: () => void;
  readonly hear: (
    chunk: LiveAudioChunkInput,
    text: string | null,
    speaker?: Speaker,
  ) => void;
  /** Ends what they are saying now and returns it instead of handing it on. */
  readonly takeOpen: () => Utterance | null;
  /** Drops the open utterance (pause or end). */
  readonly stop: () => void;
}

/** Continuous capture measures the pause itself, including during slow transcription. */
export function createUtteranceGrouper(
  services: LiveServices,
  onFinished: (utterance: Utterance) => void,
  preview: (text: string) => void = () => undefined,
): UtteranceGrouper {
  let id: string | undefined;
  const identify = () => (id ??= services.newId());
  let answered = false;
  let continuous = false;
  let parts: string[] = [];
  let speaker: Speaker;
  let startedAt = "";
  let heardAt = "";
  let timer: ReturnType<typeof setTimeout> | null = null;

  const snapshot = (): Utterance => ({
    ...attribution(speaker),
    utteranceId: identify(),
    text: parts.join(" ").trim(),
    startedAt,
    heardAt,
  });
  const take = (): Utterance | null => {
    if (timer) clearTimeout(timer);
    timer = null;
    continuous = false;
    const utterance = parts.length ? snapshot() : null;
    parts = [];
    speaker = undefined;
    id = undefined;
    return utterance;
  };
  const finish = () => {
    const utterance = take();
    if (utterance && !answered) {
      preview(
        services.settings().questions.mode === "manual" ? utterance.text : "",
      );
      onFinished(utterance);
    }
    answered = false;
  };

  return {
    identify,
    // Keep the current ID while draining pending clips, without triggering AI.
    drain() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
    hear(chunk, text, next) {
      if (chunk.speaker === "me") {
        // A reply can separate suggestions from legacy clips, never trigger
        // an automatic answer or interrupt streaming endpoint detection.
        const suggest = services.settings().questions.mode === "suggest";
        if (text && !continuous && suggest) finish();
        return;
      }
      if (text && !answered) {
        if (!parts.length) startedAt = chunk.startedAt;
        heardAt = chunk.endedAt;
        speaker = mergeSpeaker(speaker, next);
        parts.push(text);
        preview(parts.join(" "));
      }
      if (timer) clearTimeout(timer);
      continuous = chunk.endOfUtterance === false;
      if (continuous) return;
      if (chunk.endOfUtterance || !text) return finish();
      timer = setTimeout(finish, services.settings().questions.waitForPauseMs);
    },
    takeOpen() {
      if (answered || !parts.length) return null;
      // Keep the existing pause boundary. Later chunks belong to the same speech.
      answered = true;
      return snapshot();
    },
    stop() {
      take();
      answered = false;
    },
  };
}
