import type { LiveTranscriptionEngine } from "@nestor/ai-providers";
import type {
  LiveAssistantEvent,
  LiveAudioChunkInput,
  LiveLaneState,
  LiveSpeaker,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import { cleanTranscript } from "./speech-filter";

/** Chunks waiting per speaker; past this, the oldest is dropped to stay live. */
const MAX_BACKLOG = 2;

export interface TranscribedChunk {
  readonly recovered?: { speakerName?: string | undefined };
  readonly mixed?: boolean;
  readonly utteranceId?: string;
  readonly chunk: LiveAudioChunkInput;
  /** null: the chunk held no speech. */
  readonly text: string | null;
  readonly engine: string;
  readonly engineMs: number;
}

interface TranscriptionLanes {
  /** Queues a chunk for its speaker. */
  readonly push: (chunk: LiveAudioChunkInput, finishing: boolean) => void;
  readonly resetMicrophone: () => void;
  readonly drain: () => Promise<void>;
  /** Drops queued chunks and aborts the running one. */
  readonly stop: () => void;
}

interface Lane {
  readonly speaker: LiveSpeaker;
  queue: LiveAudioChunkInput[];
}

interface LaneDeps {
  readonly session: SessionController;
  readonly engine: () => LiveTranscriptionEngine | null;
  readonly onResult: (result: TranscribedChunk) => void;
}

const newLane = (speaker: LiveSpeaker): Lane => ({ speaker, queue: [] });

function laneEvent(
  target: Lane,
  state: LiveLaneState["state"],
  detail: string | null,
): LiveAssistantEvent {
  const lane = {
    speaker: target.speaker,
    state,
    pending: target.queue.length,
    detail,
  };
  return { type: "lane", lane };
}

function laneReporter(services: LiveServices) {
  return (
    target: Lane,
    state: LiveLaneState["state"],
    detail: string | null = null,
  ) => services.emit(laneEvent(target, state, detail));
}

function enqueue(target: Lane, chunk: LiveAudioChunkInput, finishing: boolean) {
  // A pause marker should never displace queued speech during a cold start.
  const last = target.queue.at(-1);
  if (
    !chunk.bytes.length &&
    chunk.endOfUtterance &&
    last?.endOfUtterance === false
  ) {
    target.queue[target.queue.length - 1] = {
      ...last,
      endOfUtterance: true,
    };
  } else target.queue.push(chunk);
  // A final upload must not evict speech already queued for the archive.
  if (!finishing && target.queue.length > MAX_BACKLOG) target.queue.shift();
}

/** The lane whose next chunk is oldest, so both speakers keep pace. */
function nextLane(lanes: readonly Lane[]): Lane | null {
  const waiting = lanes.filter((lane) => lane.queue.length > 0);
  waiting.sort((a, b) =>
    String(a.queue[0]?.startedAt).localeCompare(String(b.queue[0]?.startedAt)),
  );
  return waiting[0] ?? null;
}

/**
 * One queue per speaker, one transcription at a time across both: local
 * engines such as Hex refuse a second chunk while one is running.
 */
export function createTranscriptionLanes(
  services: LiveServices,
  deps: LaneDeps,
): TranscriptionLanes {
  const lanes = { me: newLane("me"), them: newLane("them") };
  let running: { controller: AbortController; target: Lane } | null = null;
  let pending: Promise<void> | undefined;
  const report = laneReporter(services);
  async function transcribe(
    target: Lane,
    chunk: LiveAudioChunkInput,
    engine: LiveTranscriptionEngine,
  ) {
    const epoch = deps.session.epoch();
    const controller = new AbortController();
    running = { controller, target };
    report(target, "busy");
    const started = services.clock();
    try {
      const language = services.settings().capture.language;
      const raw = await engine.transcribe(
        { ...chunk, language },
        controller.signal,
      );
      const text = raw === null ? null : cleanTranscript(raw);
      const engineMs = services.clock() - started;
      if (!controller.signal.aborted && epoch === deps.session.epoch())
        deps.onResult({ chunk, text, engine: engine.label, engineMs });
      report(target, "idle");
    } catch (error) {
      if (!controller.signal.aborted)
        report(
          target,
          "error",
          error instanceof Error ? error.message : String(error),
        );
    }
  }

  function pump(): void {
    if (running) return;
    const target = nextLane(Object.values(lanes));
    const chunk = target?.queue.shift();
    if (!target || !chunk) return;
    if (chunk.bytes.byteLength === 0) {
      deps.onResult({ chunk, text: null, engine: "", engineMs: 0 });
      return pump();
    }
    const engine = deps.engine();
    if (!engine) {
      for (const lane of Object.values(lanes)) lane.queue = [];
      return report(target, "error", "No transcription engine is set up.");
    }
    pending = transcribe(target, chunk, engine).finally(() => {
      running = null;
      pending = undefined;
      pump();
    });
  }

  return {
    push(chunk, finishing) {
      const target = lanes[chunk.speaker];
      enqueue(target, chunk, finishing);
      pump();
    },
    resetMicrophone() {
      lanes.me.queue = [];
      if (running?.target === lanes.me) running.controller.abort();
      report(lanes.me, "idle");
    },
    async drain() {
      while (pending) await pending;
    },
    stop() {
      for (const lane of Object.values(lanes)) lane.queue = [];
      running?.controller.abort();
    },
  };
}
