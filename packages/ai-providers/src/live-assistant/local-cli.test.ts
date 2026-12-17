import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { spawn } from "node:child_process";
import { createLocalCliAnswerModel } from "./local-cli";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

function harness(lines: unknown[], code = 0) {
  const stdin = new PassThrough(),
    stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    kill: vi.fn(),
  });
  child.kill.mockImplementation(() => {
    stdout.end();
    child.emit("close", null);
  });
  const ac = new AbortController();
  const onText = vi.fn();
  let body = "";
  stdin.on("data", (chunk) => {
    body += String(chunk);
  });
  stdin.once("finish", () => {
    for (const line of lines) stdout.write(JSON.stringify(line) + "\n");
    stdout.end();
    child.emit("close", code);
  });
  vi.mocked(spawn).mockReturnValue(
    child as unknown as ReturnType<typeof spawn>,
  );
  return {
    request: {
      system: "synthetic notes",
      messages: [{ role: "user" as const, text: "private question" }],
      signal: ac.signal,
      conversationKey: "local",
      onText,
    },
    child,
    body: () => body,
    ac,
    onText,
  };
}
test("Claude streams only visible text and never exposes the API key or prompt in process options", async () => {
  vi.stubEnv("NESTOR_AI_API_KEY", "test-key");
  const { request, body, onText } = harness([
    {
      type: "stream_event",
      event: { delta: { type: "thinking_delta", thinking: "hidden" } },
    },
    {
      type: "stream_event",
      event: { delta: { type: "text_delta", text: "Hello" } },
    },
    { type: "result", result: "Hello" },
  ]);
  expect(await createLocalCliAnswerModel("claude").answer(request)).toBe(
    "Hello",
  );
  expect(onText.mock.calls).toEqual([["Hello", false]]);
  expect(body()).toContain("private question");
  expect(JSON.stringify(vi.mocked(spawn).mock.calls)).not.toMatch(
    /test-key|private question|synthetic notes/,
  );
});
test("Codex only shows the completed message", async () => {
  const { request, onText } = harness([
    { type: "item.completed", item: { type: "reasoning", text: "internal" } },
    { type: "item.completed", item: { type: "agent_message", text: "Yes" } },
  ]);
  expect(await createLocalCliAnswerModel("codex").answer(request)).toBe("Yes");
  expect(onText.mock.calls).toEqual([["Yes", false]]);
});
test("failed and pre-cancelled requests never fall back to another provider", async () => {
  const { request, ac } = harness(
    [{ type: "result", is_error: true, result: "error" }],
    1,
  );
  const model = createLocalCliAnswerModel("claude");
  await expect(model.answer(request)).rejects.toThrow("signed in");
  ac.abort();
  await expect(model.answer(request)).rejects.toThrow();
  expect(spawn).toHaveBeenCalledOnce();
});

const images = Array.from({ length: 6 }, (_, index) => ({
  name: "../private filename.png",
  mimeType: ["image/png", "image/jpeg", "image/webp"][index % 3]!,
  bytes: new Uint8Array([0, index, 255]).subarray(1, 2),
}));
const messages = [
  { role: "assistant" as const, text: "prior context" },
  { role: "user" as const, text: 'Read "these" in order', images },
];

test("Claude sends ordered image blocks through stdin without filenames or duplicate bytes", async () => {
  const { request, body } = harness([{ type: "result", result: "Six" }]);
  await expect(
    createLocalCliAnswerModel("claude").answer({ ...request, messages }),
  ).resolves.toBe("Six");
  expect(vi.mocked(spawn).mock.calls[0]?.[1]).toContain("--input-format");
  expect(JSON.parse(body())).toEqual({
    type: "user",
    message: {
      role: "user",
      content: [
        ...images.map(({ mimeType, bytes }) => ({
          type: "image",
          source: {
            type: "base64",
            media_type: mimeType,
            data: Buffer.from(bytes).toString("base64"),
          },
        })),
        {
          type: "text",
          text:
            request.system +
            "\n" +
            JSON.stringify(messages.map(({ role, text }) => ({ role, text }))),
        },
      ],
    },
  });
  expect(JSON.stringify(vi.mocked(spawn).mock.calls)).not.toMatch(
    /private filename|prior context/,
  );
});

test.each(["done", "error", "abort"])(
  "Codex cleans up private image files on %s",
  async (outcome) => {
    const { request, child, ac, body } = harness(
      [
        {
          type: "item.completed",
          item: { type: "agent_message", text: "Six" },
        },
      ],
      outcome === "error" ? 1 : 0,
    );
    let folder = "";
    const files: Buffer[] = [];
    const modes: number[] = [];
    child.stdin.once("data", () => {
      const [, args, options] = vi.mocked(spawn).mock.calls[0]!;
      folder = String(options?.cwd);
      for (const [i, arg] of (args ?? []).entries()) {
        if (arg !== "--image") continue;
        const file = path.join(folder, args[i + 1]!);
        files.push(readFileSync(file));
        modes.push(statSync(file).mode & 0o777);
      }
      if (outcome === "abort") ac.abort();
    });
    const result = createLocalCliAnswerModel("codex").answer({
      ...request,
      messages,
    });
    if (outcome === "done") await expect(result).resolves.toBe("Six");
    else
      await expect(result).rejects.toThrow(
        outcome === "error" ? /images/ : /abort/i,
      );
    expect(files).toEqual(images.map((image) => Buffer.from(image.bytes)));
    if (process.platform !== "win32")
      expect(new Set(modes)).toEqual(new Set([0o600]));
    expect(folder).toBeTruthy();
    expect(existsSync(folder)).toBe(false);
    expect(body()).toContain("prior context");
    expect(body()).not.toMatch(/private filename|bytes/);
    expect(JSON.stringify(vi.mocked(spawn).mock.calls)).not.toMatch(
      /private filename|prior context/,
    );
    expect(spawn).toHaveBeenCalledOnce();
  },
);
