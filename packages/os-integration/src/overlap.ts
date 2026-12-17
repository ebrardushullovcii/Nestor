import { transcribePair } from "./parakeet";
async function separate(samples: Float32Array, model: string) {
  const { InferenceSession, Tensor } = await import("onnxruntime-node");
  const session = await InferenceSession.create(model, {
    intraOpNumThreads: 2,
    interOpNumThreads: 1,
    enableCpuMemArena: false,
    enableMemPattern: false,
  });
  try {
    const result = await session.run({
      mixture: new Tensor("float32", samples, [1, samples.length]),
    });
    const output = result[session.outputNames[0]!];
    if (
      !output ||
      output.dims[1] !== 2 ||
      !(output.data instanceof Float32Array)
    )
      return [];
    const data = output.data;
    return [data.slice(0, data.length / 2), data.slice(data.length / 2)];
  } finally {
    await session.release();
  }
}

function normalize(voice: Float32Array) {
  let peak = 0,
    energy = 0;
  for (const x of voice) {
    peak = Math.max(peak, Math.abs(x));
    energy += x * x;
  }
  if (!Number.isFinite(peak) || energy < voice.length * 1e-7) return false;
  for (let i = 0; i < voice.length; i++) voice[i] = (voice[i]! * 0.7) / peak;
  return true;
}

export async function recoverOverlap(
  folder: string,
  model: string,
  voices: Float32Array[],
) {
  const pair = voices.length === 2 ? voices : await separate(voices[0]!, model);
  if (pair.length !== 2 || !pair.every(normalize)) return [];
  return transcribePair(folder, pair);
}
