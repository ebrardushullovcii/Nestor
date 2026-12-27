import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { LiveSpeechDownload } from "@nestor/contracts";
import { plainFailure } from "@nestor/live-assistant";

// Silero VAD v6.2 (MIT), converted for transcribe.cpp, detects speech.
const silero = [
  "silero.gguf",
  "https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/silero-vad-v6.2-F32.gguf",
  "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6",
  1_241_056,
] as const;

// NVIDIA Open Model License. Install the agreement and attribution with the GGUF.
// Q5_K_M: same transcripts as Q8_0, 190 MB smaller, which a Vulkan GPU holds in full.
const unified =
  "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25";
const parakeet = [
  [
    "LICENSE",
    unified + "/LICENSE",
    "99d771ff4869fcddca4907a360e04d4c0a4627dcdc0d74f6618acabe64da5e75",
    10_597,
  ],
  [
    "NOTICE",
    unified + "/NOTICE",
    "7ba185c5fee7bce29bf44ced41a7baa5bdd4393a6f394cd1d11bada44956b3a2",
    472,
  ],
  [
    "model.gguf",
    unified + "/parakeet-unified-en-0.6b-Q5_K_M.gguf",
    "f9def6f9b4e83ab7d006df3e1b676dfa1f973a3b6da232a9c99fcaa66bcd2836",
    540_795_264,
  ],
] as const;
/** Name, address, digest and size in bytes. */
const files = [silero, ...parakeet];

const parakeetFolder = "parakeet-unified-en-q5km-v1";
// Installs nothing reads any more, removed once this one is in place.
const retired = ["parakeet-unified-en-q8-v1", "overlap-v1"];

export const speechModelFolder = (home: string) =>
  path.join(home, "speech", parakeetFolder);
export const speechModelReady = (folder: string) =>
  files.every(([name]) => existsSync(path.join(folder, name)));

const UNFINISHED = ".download-";
/** One that can't be deleted now must not stop a download. */
const remove = (folder: string) =>
  rm(folder, { recursive: true, force: true }).catch(() => undefined);
/** A connection that sends nothing for this long has ended. */
const SILENCE_MS = 30_000;

/** What a download left behind when Nestor was closed in the middle of it. */
async function removeUnfinished(folder: string) {
  const names = await readdir(folder).catch(() => []);
  for (const name of names)
    if (name.startsWith(UNFINISHED)) await remove(path.join(folder, name));
}

/** A file that can't be read says nothing about what is in it. */
async function isDamaged(file: string, digest: string, size: number) {
  try {
    if ((await stat(file)).size !== size) return true;
    const hash = createHash("sha256");
    for await (const part of createReadStream(file))
      hash.update(part as Buffer);
    return hash.digest("hex") !== digest;
  } catch (error) {
    console.warn("[Captions] Couldn’t check a speech model file.", error);
    return false;
  }
}

/** Removes the files that aren't what was downloaded. False when all are. */
async function removeDamaged(folder: string) {
  let removed = false;
  for (const [name, , digest, size] of files) {
    const file = path.join(folder, name);
    if (!(await isDamaged(file, digest, size))) continue;
    // Windows keeps a file while a speech process still has it open.
    await rm(file, { recursive: true, maxRetries: 10, retryDelay: 200 });
    console.warn(`[Captions] Removed ${name}, which was damaged.`);
    removed = true;
  }
  return removed;
}

const noRoom = (bytes: number) =>
  new Error(
    `There is no room on this computer for the speech model. It needs ${Math.round(bytes / 1e6)} MB. Free up some space, then try again.`,
  );

async function checkRoom(folder: string, bytes: number) {
  const { bavail, bsize } = await statfs(folder);
  if (bavail * bsize < bytes) throw noRoom(bytes);
}

/** `progress` hears each new whole percent. */
async function installSpeechModel(
  folder: string,
  progress: (percent: number) => void,
) {
  if (speechModelReady(folder)) return;
  await mkdir(folder, { recursive: true });
  // An earlier install keeps its verified files and fetches only what is new.
  const missing = files.filter(
    ([name]) => !existsSync(path.join(folder, name)),
  );
  const total = missing.reduce((sum, [, , , size]) => sum + size, 0);
  await checkRoom(folder, total);
  const received = countPercent(total, progress);
  const temp = await mkdtemp(path.join(folder, UNFINISHED));
  try {
    for (const [name, url, digest] of missing) {
      const bytes = verifiedBytes(url, digest, received);
      await writeFile(path.join(temp, name), bytes);
    }
    for (const [name] of missing)
      await rename(path.join(temp, name), path.join(folder, name));
    for (const name of retired)
      await remove(path.join(path.dirname(folder), name));
  } catch (error) {
    // Something else filled the disk meanwhile.
    const full = (error as NodeJS.ErrnoException).code === "ENOSPC";
    throw full ? noRoom(total) : error;
  } finally {
    await remove(temp);
  }
}

function countPercent(total: number, progress: (percent: number) => void) {
  let bytes = 0;
  let told = 0;
  return (size: number) => {
    bytes += size;
    const percent = Math.min(100, Math.floor((bytes / total) * 100));
    if (percent === told) return;
    told = percent;
    progress(percent);
  };
}

const cutOff = (cause: unknown) =>
  new Error(
    "The speech model didn’t finish downloading. Check your internet connection, then try again.",
    { cause },
  );

/** Waits for the next thing the connection sends, but not for ever. */
function patience() {
  const silence = new AbortController();
  return {
    signal: silence.signal,
    wait: async <T>(next: Promise<T>) => {
      const timer = setTimeout(() => silence.abort(), SILENCE_MS);
      try {
        return await next;
      } catch (error) {
        throw cutOff(error);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function openDownload(url: string) {
  const { signal, wait } = patience();
  const response = await wait(fetch(url, { signal }));
  if (!response.ok || !response.body)
    throw new Error(
      `The speech model can’t be downloaded right now (${response.status}). Try again later.`,
    );
  const reader = response.body.getReader();
  return { next: () => wait(reader.read()), close: () => reader.cancel() };
}

// Hash while writing so the main process never buffers an entire model.
async function* verifiedBytes(
  url: string,
  digest: string,
  received: (size: number) => void,
) {
  const { next, close } = await openDownload(url);
  const hash = createHash("sha256");
  try {
    for (;;) {
      const { done, value } = await next();
      if (done) break;
      hash.update(value);
      received(value.byteLength);
      yield value;
    }
  } finally {
    // After a broken connection this repeats its error, which is already told.
    await close().catch(() => undefined);
  }
  if (hash.digest("hex") !== digest)
    throw new Error("Couldn’t verify the speech model. Try again.");
}

/** The computer refused a file: a code says nothing to the person, not even what failed. */
function unsaved(error: unknown) {
  if (typeof (error as NodeJS.ErrnoException).code !== "string") return error;
  console.error("[Captions] Couldn’t save the speech model.", error);
  return new Error(
    "The speech model couldn’t be saved on this computer. Try again.",
    { cause: error },
  );
}

/** The one download of the speech model, wherever it was started. */
export interface SpeechDownload {
  readonly state: () => LiveSpeechDownload;
  /** Joins the download that is running, if there is one. */
  readonly install: () => Promise<void>;
  /** The model can't be opened. A damaged one goes, so it is offered again. */
  readonly check: () => void;
}

export function createSpeechDownload(
  folder: string,
  tell: (now: LiveSpeechDownload) => void,
  changed: () => void,
): SpeechDownload {
  let now: LiveSpeechDownload = { state: "idle" };
  let running: Promise<void> | null = null;
  const tidied = removeUnfinished(folder);
  /** Once for each download: a sound model that can't be opened has another reason. */
  let checked: Promise<void> | undefined;
  function change(next: LiveSpeechDownload) {
    now = next;
    tell(next);
  }
  async function run() {
    change({ state: "running", percent: 0 });
    try {
      await tidied;
      await checked;
      await installSpeechModel(folder, (percent) =>
        change({ state: "running", percent }),
      );
    } catch (error) {
      change({ state: "failed", message: plainFailure(unsaved(error)) });
      throw error;
    }
    checked = undefined;
    // First that it can listen, so no window offers the download again.
    changed();
    change({ state: "idle" });
  }
  return {
    state: () => now,
    install: () =>
      (running ??= run().finally(() => {
        running = null;
      })),
    check() {
      if (running) return;
      checked ??= removeDamaged(folder).then(
        (removed) => {
          if (removed) changed();
        },
        (error: unknown) =>
          console.error("[Captions] Couldn’t remove a damaged model.", error),
      );
    },
  };
}
