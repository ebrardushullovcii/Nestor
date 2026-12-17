import type { LiveSpeechModel } from "@nestor/contracts";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// NVIDIA FastConformer, sherpa-onnx int8 conversion (CC BY 4.0), and Silero VAD (MIT).
const repository =
  "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8/resolve/2253b9ace8a22074f5e5f0fe9102c248185c34dd";
const fastconformer = [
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
] as const;

const silero = [
  "silero.onnx",
  "https://raw.githubusercontent.com/snakers4/silero-vad/v5.1.2/src/silero_vad/data/silero_vad.onnx",
  "2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f",
] as const;

// NVIDIA Open Model License. Install the agreement and attribution with the GGUF.
const unified =
  "https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf/resolve/843b1b175ace04f5a89d379c79e2518c0d065b25";
const parakeet = [
  [
    "LICENSE",
    unified + "/LICENSE",
    "99d771ff4869fcddca4907a360e04d4c0a4627dcdc0d74f6618acabe64da5e75",
  ],
  [
    "NOTICE",
    unified + "/NOTICE",
    "7ba185c5fee7bce29bf44ced41a7baa5bdd4393a6f394cd1d11bada44956b3a2",
  ],
  [
    "model.gguf",
    unified + "/parakeet-unified-en-0.6b-Q8_0.gguf",
    "4b50b6dd862bf6e346929aaf4f5eaacec003bfa3f56462d6c874b41ef2f38795",
  ],
] as const;
// Joris Cosentino et al., Conv-TasNet Libri2Mix sepclean, 16 kHz.
// Unmodified ONNX export by welcomyou, CC BY-SA 4.0.
type Model = LiveSpeechModel | "overlap";
const files = {
  overlap: [
    [
      "split.onnx",
      "https://huggingface.co/welcomyou/convtasnet-libri2mix-16k-onnx/resolve/da50e0fa7789356790994bc898290134fef5d42d/convtasnet_16k.onnx",
      "22185d8e13bf5251c0eeab09e52099ac76c063cd9a5e5df1f5c242f535f6f151",
    ],
  ] as const,
  fastconformer: [silero, ...fastconformer],
  parakeet: [silero, ...parakeet],
};

export const speechModelFolder = (
  home: string,
  model: Model = "fastconformer",
) =>
  path.join(
    home,
    "speech",
    model === "overlap"
      ? "overlap-v1"
      : model === "parakeet"
        ? "parakeet-unified-en-q8-v1"
        : "fastconformer-en-v1",
  );
export const speechModelReady = (
  folder: string,
  model: Model = "fastconformer",
) => files[model].every(([name]) => existsSync(path.join(folder, name)));

const installing = new Map<string, Promise<void>>();
export function installSpeechModel(
  folder: string,
  model: Model = "fastconformer",
): Promise<void> {
  const pending = installing.get(folder);
  if (pending) return pending;
  const task = download(folder, model).finally(() => {
    installing.delete(folder);
  });
  installing.set(folder, task);
  return task;
}

async function download(folder: string, model: Model) {
  if (speechModelReady(folder, model)) return;
  await mkdir(folder, { recursive: true });
  const temp = await mkdtemp(path.join(folder, ".download-"));
  try {
    for (const [name, url, digest] of files[model]) {
      await writeFile(path.join(temp, name), verifiedBytes(url, digest));
    }
    if (model === "overlap")
      await writeFile(
        path.join(folder, "NOTICE"),
        [
          "Joris Cosentino et al. Conv-TasNet Libri2Mix sepclean 16 kHz",
          "Unmodified ONNX export by welcomyou",
          "https://huggingface.co/welcomyou/convtasnet-libri2mix-16k-onnx",
          "CC BY-SA 4.0 https://creativecommons.org/licenses/by-sa/4.0/",
        ].join("\n"),
      );
    for (const [name] of files[model])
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
