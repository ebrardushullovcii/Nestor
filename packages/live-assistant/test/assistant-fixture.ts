import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { LiveAudioChunkInput } from "@nestor/contracts";
import type { StreamingEngine } from "../src/live-routes";
/**
 * Streaming engine that "hears" the text packed into each PCM packet,
 * optionally after a gate opens. Like Parakeet, a non-final packet extends
 * the speaker's draft and the final packet returns the whole utterance.
 */
export function fakeEngine(gate?: Promise<void>): StreamingEngine & {
  calls: number;
} {
  const engine = {
    label: "fake",
    calls: 0,
    open(caption: (chunk: LiveAudioChunkInput, text: string) => void) {
      let closed = false;
      let pending: Promise<void>[] = [];
      let generation = 0;
      const drafts = { me: "", them: "" };
      const hear = (chunk: LiveAudioChunkInput) => {
        const text = [drafts[chunk.speaker], spoken(chunk.bytes)]
          .filter(Boolean)
          .join(" ");
        drafts[chunk.speaker] = chunk.endOfUtterance === false ? text : "";
        caption(chunk, text);
      };
      return {
        write(chunk: LiveAudioChunkInput) {
          engine.calls += 1;
          const heard = () => hear(chunk);
          if (!gate) return heard();
          const at = generation;
          pending.push(
            gate.then(() => {
              if (!closed && (chunk.speaker !== "me" || at === generation))
                heard();
            }),
          );
        },
        resetMicrophone() {
          generation += 1;
          drafts.me = "";
        },
        async finish() {
          await Promise.all(pending);
          pending = [];
        },
        close() {
          closed = true;
        },
      };
    },
  };
  return engine;
}

const PACKET_BYTES = 3072;
const spoken = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
};

export const prompts: string[] = [];

/** Streams "partial", then answers; a question containing "slow" waits to be cancelled. */
export const fakeModel: LiveAnswerModel = {
  model: "fake-model",
  reasoningEffort: "low",
  answer: ({ messages, signal, onText }) =>
    new Promise((resolve, reject) => {
      const prompt = messages.at(-1)?.text ?? "";
      prompts.push(prompt);
      onText("partial", false);
      if (prompt.includes("slow"))
        signal.addEventListener("abort", () => reject(new Error("aborted")));
      else
        resolve(`answered with ${messages.at(-1)?.images?.length ?? 0} images`);
    }),
};

/** One 96 ms PCM packet carrying the words it "contains"; final unless stated. */
export const audio = (
  sessionId: string,
  text: string,
  speaker: "me" | "them" = "them",
  endOfUtterance = true,
) => {
  const bytes = new Uint8Array(PACKET_BYTES);
  bytes.set(new TextEncoder().encode(text).subarray(0, PACKET_BYTES));
  return {
    sessionId,
    speaker,
    mimeType: "audio/pcm",
    bytes,
    endOfUtterance,
    startedAt: "2026-12-01T10:00:00.000Z",
    endedAt: "2026-12-01T10:00:04.000Z",
  };
};
