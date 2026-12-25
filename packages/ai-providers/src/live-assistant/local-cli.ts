import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import type { LiveAnswerModel } from "./answer-model";
import { localCliArgs, type LocalCliChoice } from "./local-cli-args";
import {
  LOCAL_CLI_NAMES,
  localCliEnvironment,
  type LocalCli,
} from "./local-cli-command";
import { localCliFailure } from "./local-cli-failure";
import { localCliInput } from "./local-cli-input";

type Request = Parameters<LiveAnswerModel["answer"]>[0];

/** Without a word from it for this long it hangs. Codex is silent while it thinks. */
const SILENT_MS = 10 * 60_000;
const LAST_WORDS = 4_000;

interface Event {
  type: string;
  item?: { type: string; text?: string };
  event?: { delta?: { type: string; text?: string } };
  result?: string;
  is_error?: boolean;
  message?: unknown;
  error?: { message?: string } | string;
}

function streamedText(msg: Event) {
  const delta = msg.event?.delta;
  if (msg.type === "stream_event" && delta?.type === "text_delta")
    return delta.text;
  return undefined;
}

/** What it says when it can't answer. An answer is never in here. */
function complaint(msg: Event) {
  if (msg.type === "result" && msg.is_error) return msg.result ?? "failed";
  if (msg.type === "error" && typeof msg.message === "string")
    return msg.message;
  if (msg.type === "turn.failed" && typeof msg.error === "object")
    return msg.error.message ?? "failed";
  return null;
}

function readReply(request: Request) {
  let partial = "";
  let final = "";
  // The last complaint: Codex names one each time it tries again by itself.
  let said = "";
  const add = (value: string) => {
    partial += value;
    request.onText(value, false);
  };
  return {
    said: () => said,
    line: (raw: string) => {
      if (request.signal.aborted) return;
      const msg = JSON.parse(raw) as Event;
      said = complaint(msg) ?? said;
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
      if (final.trim() && final !== partial) request.onText(final, !!partial);
      return final;
    },
  };
}

/** On Windows the tool can be a child of the one Nestor started. */
function stop(child: ChildProcess) {
  if (process.platform === "win32" && child.pid)
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], () =>
      child.kill(),
    );
  else child.kill();
}

/** Its exit code, or null when it couldn't start or was stopped. */
const ended = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });

/** Starts it, sends the question and reads until it ends. */
async function converse(
  child: ChildProcess & ReturnType<typeof spawnCli>,
  { signal }: Request,
  io: { input: Iterable<string>; line: (raw: string) => void },
) {
  let failed = false;
  let slow = false;
  let lastWords = "";
  const fail = () => {
    failed = true;
    stop(child);
  };
  const silent = () => {
    slow = true;
    fail();
  };
  let timer = setTimeout(silent, SILENT_MS);
  const abort = () => stop(child);
  signal.addEventListener("abort", abort, { once: true });
  const lines = createInterface({ input: child.stdout });
  child.stderr.on("data", (chunk) => {
    lastWords = (lastWords + String(chunk)).slice(-LAST_WORDS);
  });
  lines.on("line", (line) => {
    clearTimeout(timer);
    timer = setTimeout(silent, SILENT_MS);
    if (failed) return;
    try {
      io.line(line);
    } catch {
      fail();
    }
  });
  const done = ended(child);
  // One that ends at once doesn't take the question; its own words say why.
  const sent = pipeline(io.input, child.stdin, { signal }).catch(() => {
    failed = true;
  });
  try {
    const [code] = await Promise.all([done, sent]);
    signal.throwIfAborted();
    return { ok: code === 0 && !failed, slow, lastWords };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    lines.close();
  }
}

const spawnCli = (cli: LocalCli, args: readonly string[], cwd: string) =>
  spawn(cli.file, [...cli.before, ...args], {
    cwd,
    env: localCliEnvironment(cli),
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
  });

async function run(
  cli: LocalCli,
  choice: LocalCliChoice,
  { request, cwd }: { request: Request; cwd: string },
) {
  const { flags, input } = await localCliInput(cli.tool, request, cwd);
  const args = await localCliArgs(cli, choice, flags);
  request.signal.throwIfAborted();
  const reply = readReply(request);
  const child = spawnCli(cli, args, cwd);
  const end = await converse(child, request, { input, line: reply.line });
  const text = end.ok ? reply.finish() : "";
  if (text.trim()) return text;
  throw localCliFailure(cli.tool, reply.said() || end.lastWords, {
    pictures: flags.length > 0,
    slow: end.slow,
  });
}

/** Development only: one of the developer's own command line tools answers. */
export function createLocalCliAnswerModel(
  cli: LocalCli,
  choice: LocalCliChoice &
    Pick<LiveAnswerModel, "contextWindowTokens" | "textOnly">,
): LiveAnswerModel {
  return {
    ...choice,
    model: `${LOCAL_CLI_NAMES[cli.tool]} · ${choice.model}`,
    async answer(request) {
      request.signal.throwIfAborted();
      const cwd = await mkdtemp(path.join(tmpdir(), "nestor-local-chat-"));
      try {
        return await run(cli, choice, { request, cwd });
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}
