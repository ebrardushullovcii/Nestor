import path from "node:path";
import type { ModelOptions, TranscribeModel } from "transcribe-cpp";

// Koffi loads the library by native path, outside Electron's virtual ASAR filesystem.
async function transcribeRuntime() {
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
  return runtime;
}

/** One model file, loaded on first use and shared from then on. A failed load is tried again. */
export function sharedModel(file: string, options?: ModelOptions) {
  let model: Promise<TranscribeModel> | undefined;
  async function read() {
    try {
      const { TranscribeModel } = await transcribeRuntime();
      return await TranscribeModel.load(file, options);
    } catch (error) {
      model = undefined;
      throw error;
    }
  }
  return {
    load: () => (model ??= read()),
    /** Frees its sessions first, then the model, once the read under way is over. */
    dispose() {
      void model?.then((loaded) => loaded.dispose()).catch(() => {});
      model = undefined;
    },
  };
}
