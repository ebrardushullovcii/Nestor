import path from "node:path";
import type { Session, Stream, TranscribeModel } from "transcribe-cpp";
import { createSpeechActivity, type SpeechOptions } from "./speech-activity";

// Koffi loads the library by native path, outside Electron's virtual ASAR filesystem.
async function load(folder: string) {
  const runtime = await import("transcribe-cpp");
  const dir = runtime.artifactDir();
  const unpacked = dir.replace(/\.asar([/\\])/, ".asar.unpacked$1");
  if (unpacked !== dir)
    process.env.TRANSCRIBE_LIBRARY = path.join(
      unpacked,
      process.platform === "win32"
        ? "transcribe.dll"
        : process.platform === "darwin"
          ? "libtranscribe.dylib"
          : "libtranscribe.so",
    );
  const model = await runtime.TranscribeModel.load(
    path.join(folder, "model.gguf"),
  );
  try {
    return { model, session: model.createSession() };
  } catch (error) {
    model.dispose();
    throw error;
  }
}

/** Reuse one native model for the two short, already isolated clips. */
export async function transcribePair(
  folder: string,
  voices: readonly Float32Array[],
) {
  const { model, session } = await load(folder);
  try {
    const lines: string[] = [];
    for (const voice of voices) {
      const result = await session.run(voice, { timestamps: "none" });
      if (result.aborted || result.truncated || !result.text.trim()) return [];
      lines.push(result.text.trim());
    }
    return lines;
  } finally {
    session.dispose();
    model.dispose();
  }
}

type Handle = { model: TranscribeModel; session: Session };

// A transcribe.cpp model permits just one active stream across all sessions.
// Reuse it across turns. Only overlapping speech needs a second mmap of the GGUF.
export function createParakeetDecoder(options: SpeechOptions) {
  const handles = new Set<Handle>();
  const idle: Handle[] = [];
  async function acquire() {
    const handle = idle.pop() ?? (await load(options.folder));
    handles.add(handle);
    return handle;
  }
  return {
    create: () =>
      speaker(createSpeechActivity(options), acquire, (handle) =>
        idle.push(handle),
      ),
    dispose() {
      for (const { model, session } of handles) {
        session.dispose();
        model.dispose();
      }
      handles.clear();
      idle.length = 0;
    },
  };
}

function speaker(
  activity: ReturnType<typeof createSpeechActivity>,
  acquire: () => Promise<Handle>,
  release: (handle: Handle) => void,
) {
  let active: { stream: Stream; handle: Handle } | undefined;
  let previous = "";
  // A short utterance gets one full-context pass at the pause. Long turns
  // retain only incremental state, without periodic cuts or repeated audio.
  const audio = new Float32Array(16_000 * 15);
  let length = 0;

  async function finish() {
    if (!active) return;
    const { stream, handle } = active;
    active = undefined;
    await stream.finalize();
    let text = stream.text.full.trim();
    stream.reset();
    if (length <= audio.length) {
      const result = await handle.session.run(audio.subarray(0, length), {
        timestamps: "none",
      });
      if (!result.truncated && !result.aborted)
        text = result.text.trim() || text;
    }
    const durationMs = length / 16;
    audio.fill(0, 0, length);
    length = 0;
    previous = "";
    release(handle);
    return { text, final: true, durationMs };
  }

  return {
    async push(samples: Float32Array) {
      const speech = activity(samples);
      if (!speech) return;
      if (!active) {
        const handle = await acquire();
        const stream = await handle.session.stream({
          commitPolicy: "stable_prefix",
          timestamps: "none",
          family: {
            kind: "parakeet_buffered",
            leftMs: 5600,
            chunkMs: 560,
            rightMs: 160,
          },
        });
        active = { handle, stream };
      }
      for (const frame of speech.frames) {
        length += frame.length;
        if (length <= audio.length) audio.set(frame, length - frame.length);
        await active.stream.feed(frame);
      }
      if (speech.final) return finish();
      const text = active.stream.text.full.trim();
      if (text === previous) return;
      previous = text;
      return { text, final: false };
    },
    discard() {
      if (!active) return;
      active.stream.reset();
      release(active.handle);
      active = undefined;
      audio.fill(0, 0, length);
      length = 0;
      previous = "";
    },
    finish,
  };
}
