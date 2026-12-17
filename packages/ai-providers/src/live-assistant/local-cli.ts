import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { localCliInput } from "./local-cli-input";
import type { LiveAnswerModel } from "./answer-model";

type Tool = "codex" | "claude";
type Request = Parameters<LiveAnswerModel["answer"]>[0];

// Only for local development. Each request gets a fresh, non-persistent
// conversation. Keep the transcript off argv and Nestor secrets out of env.
function args(tool: Tool, flags: string[]) {
  return tool === "codex"
    ? [
        "exec",
        "--ignore-user-config",
        "--skip-git-repo-check",
        "--ephemeral",
        "--sandbox",
        "read-only",
        "--disable",
        "shell_tool",
        "--disable",
        "multi_agent",
        "--disable",
        "plugins",
        "--disable",
        "hooks",
        "-c",
        'web_search="disabled"',
        "-c",
        'model_reasoning_effort="low"',
        ...flags,
        "--json",
        "-",
      ]
    : [
        "-p",
        "--safe-mode",
        "--restricted",
        "--strict-mcp-config",
        "--tools",
        "",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--system-prompt",
        "Answer directly using only the supplied conversation. Never use tools.",
        "--model",
        "haiku",
        "--effort",
        "low",
        ...flags,
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
      ];
}

function environment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "HOME",
    "USER",
    "PATH",
    "LANG",
    "TMPDIR",
    "TEMP",
    "TMP",
    "SystemRoot",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

interface Event {
  type: string;
  item?: { type: string; text?: string };
  event?: { delta?: { type: string; text?: string } };
  result?: string;
  is_error?: boolean;
}

function readReply(request: Request) {
  let partial = "";
  let final = "";
  const add = (value: string) => {
    partial += value;
    request.onText(value, false);
  };
  return {
    line(raw: string) {
      if (request.signal.aborted) return;
      const msg = JSON.parse(raw) as Event;
      if (
        msg.type === "item.completed" &&
        msg.item?.type === "agent_message" &&
        msg.item.text
      ) {
        add((partial ? "\n" : "") + msg.item.text);
        final = partial;
      }
      const delta = streamedText(msg);
      if (delta) add(delta);
      if (
        msg.type === "result" &&
        !msg.is_error &&
        typeof msg.result === "string"
      )
        final = msg.result;
    },
    finish() {
      if (!final.trim()) throw new Error("The local CLI returned no answer.");
      if (final !== partial) request.onText(final, !!partial);
      return final;
    },
  };
}

async function run(tool: Tool, request: Request, cwd: string) {
  const { signal } = request;
  const { flags, input } = await localCliInput(tool, request, cwd);
  signal.throwIfAborted();
  const child = spawn(tool, args(tool, flags), {
    cwd,
    env: environment(),
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const abort = () => {
    child.kill();
  };
  signal.addEventListener("abort", abort, { once: true });
  const reply = readReply(request);
  const lines = createInterface({ input: child.stdout });
  let failed = false;
  const done = new Promise<number | null>((resolve) => {
    child.once("error", () => {
      failed = true;
    });
    child.once("close", resolve);
  });
  lines.on("line", (line) => {
    if (failed) return;
    try {
      reply.line(line);
    } catch {
      failed = true;
      abort();
    }
  });
  const sent = pipeline(input, child.stdin, { signal }).catch(() => {
    failed = true;
    abort();
  });
  try {
    const [code] = await Promise.all([done, sent]);
    signal.throwIfAborted();
    if ((code !== 0 || failed) && flags.length)
      throw new Error(
        `${tool} could not process the images. Check sign-in, model support and attachment sizes.`,
      );
    if (code !== 0 || failed)
      throw new Error(
        `Check that ${tool} is installed, up to date and signed in.`,
      );
    return reply.finish();
  } finally {
    signal.removeEventListener("abort", abort);
    lines.close();
  }
}

export function createLocalCliAnswerModel(tool: Tool): LiveAnswerModel {
  return {
    model: tool === "codex" ? "Codex CLI" : "Claude Code · Haiku",
    reasoningEffort: "low",
    async answer(request) {
      request.signal.throwIfAborted();
      const cwd = await mkdtemp(path.join(tmpdir(), "nestor-local-chat-"));
      try {
        return await run(tool, request, cwd);
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

function streamedText(msg: Event) {
  const delta = msg.event?.delta;
  if (msg.type === "stream_event" && delta?.type === "text_delta")
    return delta.text;
  return undefined;
}
