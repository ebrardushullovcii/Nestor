import {
  LiveAssistantSettingsSchema,
  LiveAudioTestSchema,
  type LiveAssistantState,
  type LiveAudioChunkInput,
} from "@nestor/contracts";
import type { LiveAnswerModel } from "@nestor/ai-providers";
import type { StreamingEngine } from "@nestor/live-assistant";
import { expect, test, vi } from "vitest";
import { testModel } from "./answering/test-model";
import { createAudioTest, testAudio } from "./transcription/test-audio";

const { answer, route } = vi.hoisted(() => ({
  answer: vi.fn<LiveAnswerModel["answer"]>(),
  route: vi.fn(),
}));
vi.mock("./answering/answer-route", () => ({ buildAnswerRoute: route }));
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

function state(): LiveAssistantState {
  const route = { ready: true, detail: null, label: "fake" };
  return {
    settings: LiveAssistantSettingsSchema.parse({}),
    status: { transcription: route, answer: route, hotkeyConflicts: [] },
    session: null,
    lines: [],
    turns: [],
    suggestions: [],
  };
}

function engine(
  open: StreamingEngine["open"],
): () => { ok: true; label: string; value: StreamingEngine } {
  return () => ({ ok: true, label: "fake", value: { label: "fake", open } });
}

test("audio tests flush only final speech, reject changed sources and oversized input, and close their own worker", async () => {
  const close = vi.fn();
  const write = vi.fn();
  const input = LiveAudioTestSchema.parse({
    speaker: "them",
    bytes: new Uint8Array(3072),
  });
  const build = engine((publish) => {
    let last: LiveAudioChunkInput;
    return {
      write(chunk) {
        write(chunk);
        last = chunk;
        publish(chunk, "draft");
      },
      finish() {
        publish({ ...last, endOfUtterance: true }, "final");
        return Promise.resolve();
      },
      close,
    };
  });
  const result = await testAudio(input, state(), build);
  expect(result.text).toBe("final");
  expect(write).toHaveBeenCalledWith(
    expect.objectContaining({ mimeType: "audio/pcm", speaker: "them" }),
  );
  expect(close).toHaveBeenCalledOnce();
  const changed = state();
  changed.settings.capture.systemAudio = false;
  await expect(testAudio(input, changed, build)).rejects.toThrow("changed");
  expect(write).toHaveBeenCalledOnce();
  expect(
    LiveAudioTestSchema.safeParse({ ...input, bytes: new Uint8Array(200000) })
      .success,
  ).toBe(false);
});

test("cancelling a pre-call test stops the speech worker", async () => {
  const source = {
    getState: () => state(),
    subscribe: () => () => undefined,
  };
  let closed = () => undefined as void;
  const test = createAudioTest(
    source,
    engine(() => ({
      write: () => undefined,
      finish: () =>
        new Promise<void>((resolve) => {
          closed = resolve;
        }),
      close: () => closed(),
    })),
  );
  const result = test.run({ speaker: "me", bytes: new Uint8Array(32) });
  test.cancel();
  await expect(result).rejects.toThrow();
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
