import type { LiveAudioChunkInput, LiveVoiceState } from "@nestor/contracts";
import type { LiveServices } from "../ports";
import { CLIP_MS, wave, type Span } from "./question-sound";

export interface VoiceClip {
  readonly bytes: Uint8Array;
  readonly spans: readonly Span[];
  readonly source: "me" | "them";
}

const describe = (next: VoiceClip, label: string, id: string) => ({
  id,
  source: next.source,
  label,
  seconds: Math.ceil((next.bytes.length - 44) / 32000),
});

/** Only the main process holds a draft. The two chat boxes see its id and duration. */
export function voiceDraft(services: LiveServices, changed: () => void) {
  let draft: LiveVoiceState["draft"];
  let clip: VoiceClip | undefined;
  let problem: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let packets: Uint8Array[] = [];
  let size = 0;
  function clear() {
    clearTimeout(timer);
    packets = [];
    size = 0;
    draft = undefined;
    clip = undefined;
    problem = undefined;
  }
  function attach(next: VoiceClip, label: string) {
    clear();
    clip = next;
    draft = describe(next, label, services.newId());
    changed();
  }
  function stop() {
    const bytes = wave(packets);
    if (bytes)
      return attach({ bytes, source: "me", spans: [] }, "Voice message");
    clear();
    problem = "No microphone audio. Check the mic and try recording again.";
    changed();
  }
  return {
    clear,
    state: (): Partial<LiveVoiceState> =>
      draft ? { draft } : problem ? { problem } : {},
    attach,
    record() {
      clear();
      draft = {
        id: services.newId(),
        source: "me",
        recordingSince: services.clock(),
        label: "Recording",
      };
      timer = setTimeout(stop, CLIP_MS);
      changed();
    },
    hear({ bytes, startedAt }: LiveAudioChunkInput) {
      if (
        draft?.recordingSince === undefined ||
        Date.parse(startedAt) < draft.recordingSince ||
        bytes.length % 2 ||
        !bytes.length
      )
        return;
      const part = bytes.slice(0, CLIP_MS * 32 - size);
      packets.push(part);
      size += part.length;
      if (size >= CLIP_MS * 32 || packets.length >= 1000) stop();
    },
    edit(id: string, action: "remove" | "stop") {
      if (!draft || id !== draft.id) return;
      if (action === "stop" && draft.recordingSince !== undefined)
        return stop();
      if (action === "remove") {
        clear();
        changed();
      }
    },
    take(id: string) {
      if (!draft || draft.id !== id || !clip)
        throw new Error("That audio is no longer attached. Add it again.");
      const next = { clip, label: draft.label };
      clear();
      changed();
      return next;
    },
  };
}
