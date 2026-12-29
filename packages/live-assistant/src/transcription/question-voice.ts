import type { LiveAnswerModel } from "@nestor/ai-providers";
import type {
  LiveAudioChunkInput,
  LiveQuestionInput,
  LiveTurn,
  LiveSession,
  LiveVoiceCommand,
  LiveVoiceState,
} from "@nestor/contracts";
import type { LiveServices } from "../ports";
import type { Span } from "./question-sound";
import type { SessionController } from "../session/session-controller";
import type { Utterance } from "../language/speech";
import { questionBuffer } from "./question-buffer";
import { spansOf } from "./question-sound";
import { voiceDraft, type VoiceClip } from "./voice-draft";

export interface Delivery {
  readonly kind?: LiveTurn["voice"];
  readonly label?: string;
  readonly valid: () => boolean;
  clip?: VoiceClip;
}

const text = (kind?: LiveTurn["voice"]): Delivery => ({
  kind,
  valid: () => true,
});
const choose = "Choose GPT-6.3 Astra for this request to send audio.";
export type QuestionVoice = ReturnType<typeof questionVoice>;

export function questionVoice(
  services: LiveServices,
  session: SessionController,
  deps: VoiceDeps,
) {
  const sound = questionBuffer(services, tell);
  const draft = voiceDraft(services, tell);
  let generation = 0;
  const state = (): LiveVoiceState => ({ ...sound.state(), ...draft.state() });
  function tell() {
    const current = session.current();
    if (current)
      services.emit({ type: "voice", sessionId: current.id, voice: state() });
  }
  function reset(next: LiveQuestionInput = "transcript") {
    generation++;
    sound.reset(next);
    draft.clear();
    tell();
  }
  function receive(chunk: LiveAudioChunkInput) {
    if (chunk.speaker === "me") draft.hear(chunk);
    else sound.receive(chunk);
  }
  const command = voiceCommands({
    services,
    session,
    deps,
    draft,
    sound,
    select(action) {
      generation++;
      deps.inputChanged();
      if (action.action === "next") sound.next(action.enabled);
      else sound.select(action.input);
    },
  });
  function delivery(ask: SpokenAsk, model: LiveAnswerModel): Delivery {
    const before = generation;
    const epoch = session.epoch();
    const valid = () =>
      generation === before &&
      epoch === session.epoch() &&
      session.current()?.status === "active";
    if (ask.voiceId) {
      if (!model.audioInput)
        throw new Error(
          "Remove the picture or use the same Astra connection for screenshots and answers.",
        );
      if (!valid()) throw new Error("Resume the call before sending audio.");
      const { clip, label } = draft.take(ask.voiceId);
      const mode =
        clip.source === "them"
          ? sound.take(clip.spans, true).kind
          : "transcript";
      if (clip.source === "them") deps.used(clip.spans.at(-1)?.heardAt);
      return {
        clip,
        valid,
        kind: manualInput(clip, mode),
        label,
      };
    }
    if (!ask.spans || !sound.sendsAudio() || !valid()) return text();
    return spokenDelivery(ask.spans, ask.sentAs, { model, valid, sound });
  }
  return {
    state,
    command,
    receive,
    delivery,
    reset,
    rest: () => reset(sound.state().input),
    sendsAudio: sound.sendsAudio,
    bufferChanged: sound.bufferChanged,
  };
}

function spokenDelivery(
  spans: readonly Span[],
  sentAs: SpokenAsk["sentAs"],
  {
    model,
    valid,
    sound,
  }: {
    model: LiveAnswerModel;
    valid: () => boolean;
    sound: ReturnType<typeof questionBuffer>;
  },
): Delivery {
  const fallback =
    sentAs === "edited"
      ? "edited"
      : !model.audioInput
        ? "unsupported"
        : undefined;
  const { kind, bytes } = sound.take(spans, !!fallback);
  if (kind === "transcript") return text();
  if (fallback) return text(fallback);
  return bytes
    ? { kind, clip: { bytes, source: "them", spans }, valid }
    : text("expired");
}

function manualInput(clip: VoiceClip, input: LiveQuestionInput) {
  if (clip.source === "me") return "microphone";
  return input === "both" ? "both" : "audio";
}

export interface SpokenAsk {
  readonly spans?: readonly Span[];
  readonly voiceId?: string | undefined;
  readonly sentAs?: LiveTurn["sentAs"] | undefined;
}

interface VoiceDeps {
  readonly inputChanged: () => void;
  readonly latest: () => Utterance | undefined;
  readonly model: (session: LiveSession) => LiveAnswerModel | null;
  readonly ending: () => boolean;
  readonly used: (heardAt: string | undefined) => void;
}

function voiceCommands({
  services,
  session,
  deps,
  draft,
  sound,
  select,
}: {
  services: LiveServices;
  session: SessionController;
  deps: VoiceDeps;
  draft: ReturnType<typeof voiceDraft>;
  sound: ReturnType<typeof questionBuffer>;
  select: (
    action: Extract<LiveVoiceCommand, { action: "input" | "next" }>,
  ) => void;
}) {
  function ready(action: LiveVoiceCommand, current: LiveSession) {
    if (current.status !== "active") throw new Error("Resume the call first.");
    if (!deps.model(current)?.audioInput) throw new Error(choose);
    const { capture } = services.settings();
    if (draft.state().draft)
      throw new Error("Send or remove the attached audio first.");
    if (action.action === "record") {
      if (!capture.microphone)
        throw new Error("Turn on Microphone in Audio & access first.");
      draft.record();
      return false;
    }
    if (!capture.systemAudio)
      throw new Error("Turn on Call audio in Audio & access first.");

    return true;
  }
  function attachLatest() {
    const phrase = deps.latest();
    const spans = phrase ? spansOf(phrase) : [];
    const bytes = sound.read(spans);
    if (!bytes || !phrase)
      throw new Error(
        "No complete question from the last minute. Wait for them to speak or type a question.",
      );
    draft.attach({ bytes, spans, source: "them" }, phrase.text);
  }
  return (action: LiveVoiceCommand) => {
    if (deps.ending()) throw new Error("This call is ending.");
    const current = session.current();
    if (!current || action.sessionId !== current.id)
      throw new Error("That call ended.");
    if (action.action === "remove" || action.action === "stop")
      return draft.edit(action.id, action.action);
    if (action.action === "next" && !action.enabled) return select(action);
    if (!ready(action, current)) return;
    if (action.action === "input" || action.action === "next") {
      select(action);
      return;
    }
    attachLatest();
  };
}
