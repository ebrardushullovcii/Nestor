import {
  LiveAssistantSettingsSchema,
  LiveAudioTestSchema,
  type LiveAssistantState,
  type LiveAudioChunkInput,
} from "@nestor/contracts";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import { expect, test, vi } from "vitest";
import { testModel } from "./test-model";
import { createAudioTest, testAudio } from "./test-audio";

const { answer, route } = vi.hoisted(() => ({
  answer: vi.fn<LiveAnswerModel["answer"]>(),
  route: vi.fn(),
}));
vi.mock("./answer-route", () => ({ buildAnswerRoute: route }));
vi.mock("electron", () => ({
  nativeImage: {
    createFromBitmap: (pixels: Buffer) => ({ toPNG: () => pixels }),
  },
}));

test("connection checks use a fresh conversation, the saved route and no call context", async () => {
  const settings = LiveAssistantSettingsSchema.parse({
    answer: { instructions: "private", technical: { model: "code" } },
  });
  route.mockReturnValue({ ok: true, value: { answer } });
  answer.mockResolvedValueOnce("OK");
  expect(
    (await testModel("technical", settings.answer)).latencyMs,
  ).toBeGreaterThanOrEqual(0);
  expect(route).toHaveBeenLastCalledWith(settings.answer.technical);
  const [input] = answer.mock.calls[0]!;
  expect(input.conversationKey).toMatch(/^live-test:/);
  expect(input.messages).toEqual([{ role: "user", text: "Reply with OK." }]);
  expect(JSON.stringify(input)).not.toContain("private");
  answer.mockResolvedValueOnce(" ");
  await expect(testModel("chat", settings.answer)).rejects.toThrow("empty");
});

test("the screenshot test requires an accurate reading of the generated image", async () => {
  const { answer: settings } = LiveAssistantSettingsSchema.parse({
    answer: { vision: { model: "image" } },
  });
  route.mockReturnValue({ ok: true, value: { answer } });
  answer.mockResolvedValueOnce("OK");
  await expect(testModel("vision", settings)).rejects.toThrow("test image");
  answer.mockImplementationOnce(({ messages }) => {
    const pixels = Buffer.from(messages[0]!.images![0]!.bytes);
    const colors: Record<string, string> = {
      "0000ff": "red",
      ff0000: "blue",
      "00ff00": "green",
      "00ffff": "yellow",
      "000000": "black",
    };
    return Promise.resolve(
      [0, 80, 160, 240, 320]
        .map((x) => colors[pixels.toString("hex", x * 4, x * 4 + 3)])
        .join(", "),
    );
  });
  await expect(testModel("vision", settings)).resolves.toHaveProperty(
    "latencyMs",
  );
  expect(route).toHaveBeenLastCalledWith(settings.vision);
});

function state(streaming: boolean): LiveAssistantState {
  const route = { ready: true, detail: null, label: "fake" };
  return {
    settings: LiveAssistantSettingsSchema.parse({
      transcription: { streaming },
    }),
    status: { transcription: route, answer: route, hotkeyConflicts: [] },
    session: null,
    lines: [],
    turns: [],
    suggestions: [],
  };
}

test("command tests use the chosen language and reject changed sources and oversized input", async () => {
  const input = LiveAudioTestSchema.parse({
    speaker: "me",
    mimeType: "audio/wav",
    bytes: new Uint8Array(128),
  });
  const transcribe = vi.fn().mockResolvedValue(" sample ");
  const settings = state(false);
  settings.settings.capture.language = "de";
  const build = () => ({
    ok: true as const,
    label: "fake",
    value: { label: "fake", id: "fake", transcribe },
  });
  await expect(testAudio(input, settings, build)).resolves.toMatchObject({
    text: "sample",
  });
  expect(transcribe).toHaveBeenCalledWith(
    { ...input, language: "de" },
    expect.any(AbortSignal),
  );
  settings.settings.capture.microphone = false;
  await expect(testAudio(input, settings, build)).rejects.toThrow("changed");
  expect(transcribe).toHaveBeenCalledOnce();
  expect(
    LiveAudioTestSchema.safeParse({ ...input, bytes: new Uint8Array(200000) })
      .success,
  ).toBe(false);
});

test("streaming tests flush only final speech and always close their own worker", async () => {
  const close = vi.fn();
  const input = LiveAudioTestSchema.parse({
    speaker: "them",
    mimeType: "audio/pcm",
    bytes: new Uint8Array(3072),
  });
  const result = await testAudio(input, state(true), () => ({
    ok: true,
    label: "fake",
    value: {
      label: "fake",
      open(publish) {
        let last: LiveAudioChunkInput;
        return {
          write(chunk) {
            last = chunk;
            publish(chunk, "draft");
          },
          finish() {
            publish({ ...last, endOfUtterance: true }, "final");
            return Promise.resolve();
          },
          close,
        };
      },
    },
  }));
  expect(result.text).toBe("final");
  expect(close).toHaveBeenCalledOnce();
});

test("cancelling a pre-call test interrupts a pending command", async () => {
  const source = {
    getState: () => state(false),
    subscribe: () => () => undefined,
  };
  const test = createAudioTest(source, () => ({
    ok: true,
    label: "fake",
    value: {
      id: "fake",
      label: "fake",
      transcribe: (_chunk, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("stopped")));
        }),
    },
  }));
  const result = test.run({
    speaker: "me",
    mimeType: "audio/wav",
    bytes: new Uint8Array(32),
  });
  test.cancel();
  await expect(result).rejects.toThrow("stopped");
});

test("connection timing counts the first visible text of the successful attempt", async () => {
  const settings = LiveAssistantSettingsSchema.parse({});
  route.mockReturnValue({ ok: true, value: { answer } });
  let now = 100;
  const timer = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    answer.mockImplementationOnce(({ onText }) => {
      onText("discarded", false);
      onText("", true);
      onText(" ", false);
      now += 25;
      onText("O", false);
      now += 50;
      onText("K", false);
      return Promise.resolve("OK");
    });
    expect(await testModel("chat", settings.answer)).toEqual({
      firstTextMs: 25,
      latencyMs: 75,
    });
  } finally {
    timer.mockRestore();
  }
});
