import type {
  LiveAudioChunkInput,
  LiveSpeechWorkerInput,
  LiveSpeechWorkerOutput,
} from "@nestor/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { speechEngine } from "./speech-engine";

type Speech = (letter: string) => void;
const PACKET = 100;

/** A letter is a loud packet, "." the pause that ends a phrase. */
function call(options: { packetMs: number; speaker?: "me" }) {
  const lines: string[] = [];
  const delays: (string | null)[] = [];
  const missing: string[] = [];
  const engines: { crash: () => void; hang: () => void }[] = [];
  let said = 0;
  const stream = speechEngine(
    ({ message, exit }) => {
      let phrase = "";
      let hung = false;
      let gone = false;
      const answer = (output: LiveSpeechWorkerOutput) => {
        if (!hung && !gone) message(output);
      };
      let last: Exclude<LiveSpeechWorkerInput, string | null> | undefined;
      /** The end of the sound is also the end of the phrase. */
      const finish = (answered: null | "ready") => {
        const chunk = {
          ...last!,
          bytes: new Uint8Array(),
          endOfUtterance: true,
        };
        if (phrase) answer({ chunk, text: phrase });
        phrase = "";
        answer(answered);
      };
      engines.push({
        crash: () => {
          gone = true;
          exit("crashed");
        },
        hang: () => {
          hung = true;
        },
      });
      return {
        stop: () => {
          gone = true;
        },
        send(input: LiveSpeechWorkerInput) {
          if (input && typeof input !== "string") last = input;
          setTimeout(() => {
            if (input === null) return finish(null);
            if (input === "end-microphone") return finish("ready");
            if (typeof input === "string") return;
            const letter = String.fromCharCode(input.bytes[1]!);
            // Sound that every engine gets stuck on.
            if (letter === "!") hung = true;
            if (letter !== ".") phrase += letter;
            const final = letter === "." && !!phrase;
            const chunk = { ...input, bytes: new Uint8Array() };
            if (phrase)
              answer({
                chunk: { ...chunk, endOfUtterance: final },
                text: phrase,
              });
            if (final) phrase = "";
            answer("ready");
          }, options.packetMs);
        },
      };
    },
    {
      clock: Date.now,
      caption: ({ chunk, text }) => {
        if (chunk.endOfUtterance) lines.push(text);
      },
      read: () => undefined,
      delay: (delay) => delays.push(delay?.message ?? null),
      missing: ({ startedAt }) => missing.push(startedAt),
      rested: () => undefined,
    },
  );
  const say: Speech = (letter) => {
    const bytes = new Uint8Array(32).fill(letter.charCodeAt(0));
    const startedAt = new Date(said++ * PACKET).toISOString();
    const endedAt = new Date(said * PACKET).toISOString();
    const packet: LiveAudioChunkInput = {
      ...{ sessionId: "call", speaker: options.speaker ?? "them" },
      mimeType: "audio/pcm",
      ...{ bytes, startedAt, endedAt },
    };
    stream.write(packet);
    vi.advanceTimersByTime(PACKET);
  };
  const talk = (text: string) => [...text].forEach(say);
  return { stream, talk, lines, delays, missing, engines };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("keeps every phrase when the engine is slower than the call", () => {
  const { talk, lines, delays, missing } = call({ packetMs: 3 * PACKET });
  for (let i = 0; i < 40; i++) talk("abcdefg.");
  expect(delays.at(-1)).toMatch(/^Captions are \d+ s behind, catching up$/);
  vi.advanceTimersByTime(120_000);
  expect(lines).toEqual(Array(40).fill("abcdefg"));
  expect(delays.at(-1)).toBeNull();
  expect(missing).toEqual([]);
});

it("reads an open phrase again after a crash, and a finished one never", () => {
  const { talk, lines, engines, missing } = call({ packetMs: 10 });
  talk("one.tw");
  engines[0]!.crash();
  talk("o.three.");
  engines[1]!.crash();
  talk("..four.");
  expect(lines).toEqual(["one", "two", "three", "four"]);
  expect(engines).toHaveLength(3);
  expect(missing).toEqual([]);
});

it("replaces an engine that stops answering", () => {
  const { talk, lines, engines } = call({ packetMs: 10 });
  talk("one.tw");
  engines[0]!.hang();
  talk("o.");
  vi.advanceTimersByTime(31_000);
  talk("three.");
  expect(lines).toEqual(["one", "two", "three"]);
  expect(engines).toHaveLength(2);
});

it("ends soon with every word when the engine hangs", async () => {
  const { talk, stream, lines, engines, missing } = call({ packetMs: 10 });
  talk("one.tw");
  engines[0]!.hang();
  talk("o.");
  const finished = stream.finish();
  vi.advanceTimersByTime(12_000);
  await finished;
  expect(lines).toEqual(["one", "two"]);
  expect(missing).toEqual([]);
});

it("says where words are missing when no engine gets past them", () => {
  const { talk, lines, missing } = call({ packetMs: 10 });
  talk("one.twowo!o.three.");
  vi.advanceTimersByTime(300_000);
  expect(lines[0]).toBe("one");
  expect(lines.at(-1)).toBe("three");
  expect(missing).toEqual([new Date(4 * PACKET).toISOString()]);
});

it("finishes what was heard before a pause, also after a crash", () => {
  const { talk, lines, stream, missing, engines } = call({
    packetMs: 3 * PACKET,
  });
  talk("one.two");
  stream.rest();
  engines[0]!.crash();
  vi.advanceTimersByTime(60_000);
  expect(lines).toEqual(["one", "two"]);
  expect(missing).toEqual([]);
});

it("keeps the order when the call goes on, rests and ends early", async () => {
  const { talk, lines, stream, missing } = call({ packetMs: 3 * PACKET });
  talk("one");
  stream.rest();
  stream.rest();
  talk("two.three");
  stream.rest();
  talk("four");
  const finished = stream.finish();
  vi.advanceTimersByTime(30_000);
  await finished;
  expect(lines).toEqual(["one", "two", "three", "four"]);
  expect(missing).toEqual([]);
});

it("ends at once when everything was written down in a pause", async () => {
  const { talk, stream, lines, engines } = call({ packetMs: 10 });
  talk("one");
  stream.rest();
  vi.advanceTimersByTime(1000);
  await stream.finish();
  expect(lines).toEqual(["one"]);
  expect(engines).toHaveLength(1);
});

it("writes down what was said before the microphone changed, also after a crash", () => {
  const { talk, lines, stream, missing, engines } = call({
    packetMs: 3 * PACKET,
    speaker: "me",
  });
  talk("one.two");
  stream.endMicrophone();
  engines[0]!.crash();
  talk("three.");
  vi.advanceTimersByTime(60_000);
  expect(lines).toEqual(["one", "two", "three"]);
  expect(engines).toHaveLength(2);
  expect(missing).toEqual([]);
});
