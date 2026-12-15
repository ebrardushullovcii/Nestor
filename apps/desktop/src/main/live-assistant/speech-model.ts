import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// NVIDIA FastConformer, sherpa-onnx int8 conversion (CC BY 4.0), and Silero VAD (MIT).
const repository =
  "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8/resolve/2253b9ace8a22074f5e5f0fe9102c248185c34dd";
const files = [
  [
    "model.int8.onnx",
    repository + "/model.int8.onnx",
    "bf402c371a293707e90413c5df85484c8bc3aaa7081289c0007aab5ee8ac8e22",
  ],
  [
    "tokens.txt",
    repository + "/tokens.txt",
    "618dc110fc2213886b52e063ff42329bbdf37a266ca7705184090fa5f39f3131",
  ],
  [
    "silero.onnx",
    "https://raw.githubusercontent.com/snakers4/silero-vad/v5.1.2/src/silero_vad/data/silero_vad.onnx",
    "2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f",
  ],
] as const;

export const speechModelFolder = (home: string) =>
  path.join(home, "speech", "fastconformer-en-v1");
export const speechModelReady = (folder: string) =>
  files.every(([name]) => existsSync(path.join(folder, name)));

let installing: Promise<void> | undefined;
export function installSpeechModel(folder: string): Promise<void> {
  installing ??= download(folder).finally(() => {
    installing = undefined;
  });
  return installing;
}

async function download(folder: string) {
  if (speechModelReady(folder)) return;
  await mkdir(folder, { recursive: true });
  const temp = await mkdtemp(path.join(folder, ".download-"));
  try {
    for (const [name, url, digest] of files) {
      await writeFile(path.join(temp, name), verifiedBytes(url, digest));
    }
    for (const [name] of files)
      await rename(path.join(temp, name), path.join(folder, name));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Hash while writing so the main process never buffers an entire model.
async function* verifiedBytes(url: string, digest: string) {
  const response = await fetch(url);
  if (!response.ok || !response.body)
    throw new Error(`Speech model download failed (${response.status}).`);
  const reader = response.body.getReader();
  const hash = createHash("sha256");
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      yield value;
    }
  } finally {
    await reader.cancel();
  }
  if (hash.digest("hex") !== digest)
    throw new Error("Could not verify the speech model. Retry the download.");
}
