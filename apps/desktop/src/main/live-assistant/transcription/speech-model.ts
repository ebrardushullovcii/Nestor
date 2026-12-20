import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// Silero VAD v6.2 (MIT), converted for transcribe.cpp, detects speech.
const silero = [
  "silero.gguf",
  "https://huggingface.co/handy-computer/silero-vad-v6.2-gguf/resolve/a9b2d61c20ae4ddf3644edb34969e8185a485448/silero-vad-v6.2-F32.gguf",
  "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6",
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
  ],
  [
    "NOTICE",
    unified + "/NOTICE",
    "7ba185c5fee7bce29bf44ced41a7baa5bdd4393a6f394cd1d11bada44956b3a2",
  ],
  [
    "model.gguf",
    unified + "/parakeet-unified-en-0.6b-Q5_K_M.gguf",
    "f9def6f9b4e83ab7d006df3e1b676dfa1f973a3b6da232a9c99fcaa66bcd2836",
  ],
] as const;
// Joris Cosentino et al., Conv-TasNet Libri2Mix sepclean, 16 kHz.
// Unmodified ONNX export by welcomyou, CC BY-SA 4.0.
type Model = "parakeet" | "overlap";
const files = {
  overlap: [
    [
      "split.onnx",
      "https://huggingface.co/welcomyou/convtasnet-libri2mix-16k-onnx/resolve/da50e0fa7789356790994bc898290134fef5d42d/convtasnet_16k.onnx",
      "22185d8e13bf5251c0eeab09e52099ac76c063cd9a5e5df1f5c242f535f6f151",
    ],
  ] as const,
  parakeet: [silero, ...parakeet],
};

const parakeetFolder = "parakeet-unified-en-q5km-v1";
// Replaced installs, removed once the new one is in place.
const retired = ["parakeet-unified-en-q8-v1"];

export const speechModelFolder = (home: string, model: Model = "parakeet") =>
  path.join(
    home,
    "speech",
    model === "overlap" ? "overlap-v1" : parakeetFolder,
  );
export const speechModelReady = (folder: string, model: Model = "parakeet") =>
  files[model].every(([name]) => existsSync(path.join(folder, name)));

const installing = new Map<string, Promise<void>>();
export function installSpeechModel(
  folder: string,
  model: Model = "parakeet",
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
  // An earlier install keeps its verified files and fetches only what is new.
  const missing = files[model].filter(
    ([name]) => !existsSync(path.join(folder, name)),
  );
  try {
    for (const [name, url, digest] of missing) {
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
    for (const [name] of missing)
      await rename(path.join(temp, name), path.join(folder, name));
    if (model === "parakeet")
      for (const name of retired)
        await rm(path.join(path.dirname(folder), name), {
          recursive: true,
          force: true,
        });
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
