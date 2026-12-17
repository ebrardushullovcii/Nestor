import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  audioFileExtension,
  fillPlaceholders,
  readTranscriptOutput,
  splitCommandLine,
} from "./command-line";
import type {
  LiveAudioChunk,
  LiveTranscriptionEngine,
} from "./transcription-engine";

const execFileAsync = promisify(execFile);

/** Engines such as Hex exit non-zero when a chunk is silent; that is not a failure. */
function silenceAsEmpty(error: unknown): string {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  if (typeof stderr === "string" && /no speech/iu.test(stderr)) return "";
  throw error;
}

interface CommandTranscriptionOptions {
  readonly command: string;
  readonly timeoutMs: number;
  readonly label?: string | undefined;
}

/**
 * Runs a local speech-to-text CLI per chunk. The chunk is written to a
 * private temp folder that is removed when the command exits.
 */
export function createCommandTranscriptionEngine(
  options: CommandTranscriptionOptions,
): LiveTranscriptionEngine {
  const [executable, ...args] = splitCommandLine(options.command);
  if (executable === undefined)
    throw new Error("No transcription command is set.");
  const label = options.label ?? path.basename(executable);

  async function transcribe(
    chunk: LiveAudioChunk,
    signal: AbortSignal,
  ): Promise<string | null> {
    const folder = await mkdtemp(path.join(os.tmpdir(), "nestor-live-stt-"));
    const audio = path.join(
      folder,
      `chunk${audioFileExtension(chunk.mimeType)}`,
    );
    const output = path.join(folder, "transcript.txt");
    try {
      await writeFile(audio, chunk.bytes);
      const values = {
        audio,
        output,
        language: chunk.language,
        source: chunk.speaker,
      };
      const stdout = await execFileAsync(
        executable as string,
        args.map((arg) => fillPlaceholders(arg, values)),
        {
          timeout: options.timeoutMs,
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          signal,
        },
      ).then(({ stdout: text }) => text, silenceAsEmpty);
      const fromFile =
        stdout.trim().length > 0
          ? ""
          : await readFile(output, "utf8").catch(() => "");
      return readTranscriptOutput(stdout.trim().length > 0 ? stdout : fromFile);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  return { id: "command", label, transcribe };
}
