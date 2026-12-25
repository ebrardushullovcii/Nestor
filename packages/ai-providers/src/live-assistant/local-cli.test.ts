import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, test, vi } from "vitest";
import { execFile, spawn } from "node:child_process";
import { createLocalCliAnswerModel } from "./local-cli";

// Codex is asked which tools it has before each question.
vi.mock("node:child_process", () => ({
  spawn: vi.fn(),
  execFile: vi.fn(
    (
      _file: string,
      _args: string[],
      _options: object,
      done: (error: null, out: string, err: string) => void,
    ) => done(null, "apps  stable  true\nshell_tool  stable  true\n", ""),
  ),
}));
const model = (
  tool: "claude" | "codex",
  choice = { model: "haiku", reasoningEffort: "low" },
) =>
  createLocalCliAnswerModel(
    { tool, file: "/tools/" + tool, before: [] },
    choice,
  );
const argsOf = () => vi.mocked(spawn).mock.calls[0]![1];
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

function harness(lines: unknown[], code = 0) {
  const stdin = new PassThrough(),
    stdout = new PassThrough(),
    stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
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
  expect(await model("claude").answer(request)).toBe("Hello");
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
  expect(await model("codex").answer(request)).toBe("Yes");
  expect(onText.mock.calls).toEqual([["Yes", false]]);
});
test("failed and pre-cancelled requests never fall back to another provider", async () => {
  const { request, ac } = harness(
    [
      {
        type: "result",
        is_error: true,
        result: "Not logged in · Please run /login",
      },
    ],
    1,
  );
  const claude = model("claude");
  await expect(claude.answer(request)).rejects.toThrow(
    "Claude Code is signed out",
  );
  ac.abort();
  await expect(claude.answer(request)).rejects.toThrow();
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
  await expect(model("claude").answer({ ...request, messages })).resolves.toBe(
    "Six",
  );
  expect(vi.mocked(spawn).mock.calls[0]?.[1]).toContain("--input-format");
  expect(JSON.parse(body())).toEqual({
    type: "user",
    message: {
      role: "user",
      content: [
        ...images.flatMap(({ mimeType, bytes }, index) => [
          { type: "text", text: `Picture ${index + 1}:` },
          {
            type: "image",
            source: {
              type: "base64",
              media_type: mimeType,
              data: Buffer.from(bytes).toString("base64"),
            },
          },
        ]),
        {
          type: "text",
          text:
            request.system +
            "\nPictures are numbered in the order they are attached. Each message lists those sent with it.\n" +
            // Or earlier ones pass for new.
            JSON.stringify([
              { role: "assistant", text: "prior context" },
              {
                role: "user",
                text: 'Read "these" in order',
                pictures: [1, 2, 3, 4, 5, 6],
              },
            ]),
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
    const result = model("codex").answer({
      ...request,
      messages,
    });
    if (outcome === "done") await expect(result).resolves.toBe("Six");
    else
      await expect(result).rejects.toThrow(
        outcome === "error" ? /pictures/ : /abort/i,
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

test("a typed model stays one argument, and Codex runs without the tools it has", async () => {
  const { request } = harness([
    { type: "item.completed", item: { type: "agent_message", text: "Yes" } },
  ]);
  await model("codex", {
    model: "--sandbox danger-full-access",
    reasoningEffort: "high",
  }).answer(request);
  const args = argsOf();
  expect(args).toContain("--model=--sandbox danger-full-access");
  expect(args[args.indexOf("--sandbox") + 1]).toBe("read-only");
  expect(args).toContain('model_reasoning_effort="high"');
  expect(args.filter((_, i) => args[i - 1] === "--disable")).toEqual([
    "shell_tool",
    "apps",
  ]);
  expect(vi.mocked(execFile).mock.calls[0]![1]).toEqual(["features", "list"]);
});
test("the tool’s own default names no model, and an effort it lacks becomes low", async () => {
  const { request } = harness([{ type: "result", result: "Yes" }]);
  await model("claude", { model: "default", reasoningEffort: "none" }).answer(
    request,
  );
  const args = argsOf();
  expect(args.join(" ")).not.toContain("--model");
  expect(args[args.indexOf("--effort") + 1]).toBe("low");
  expect(args[args.indexOf("--tools") + 1]).toBe("");
});
test("only listed variables reach the tool, and its own folder comes first in PATH", async () => {
  for (const name of [
    "NESTOR_AI_API_KEY",
    "NESTOR_LIVE_CLIPROXY_KEY",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
  ])
    vi.stubEnv(name, "test-secret");
  const { request } = harness([{ type: "result", result: "Yes" }]);
  await model("claude").answer(request);
  const env = vi.mocked(spawn).mock.calls[0]![2].env!;
  expect(JSON.stringify(env)).not.toContain("test-secret");
  expect(env.PATH!.split(path.delimiter)[0]).toBe("/tools");
});
