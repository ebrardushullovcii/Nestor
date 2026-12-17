import type { LiveAnswerModel } from "@nestor/ai-providers";
/** Engine that "hears" the chunk's bytes as text, optionally after a gate opens. */
export function fakeEngine(gate?: Promise<void>) {
  const engine = {
    id: "fake",
    label: "fake",
    calls: 0,
    running: 0,
    mostAtOnce: 0,
    async transcribe(chunk: { bytes: Uint8Array }) {
      engine.calls += 1;
      engine.running += 1;
      engine.mostAtOnce = Math.max(engine.mostAtOnce, engine.running);
      await gate;
      await new Promise((resolve) => setTimeout(resolve, 5));
      engine.running -= 1;
      return new TextDecoder().decode(chunk.bytes);
    },
  };
  return engine;
}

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

export const audio = (
  sessionId: string,
  text: string,
  speaker: "me" | "them" = "them",
) => ({
  sessionId,
  speaker,
  mimeType: "audio/webm",
  bytes: new TextEncoder().encode(text),
  startedAt: "2026-12-01T10:00:00.000Z",
  endedAt: "2026-12-01T10:00:04.000Z",
});
