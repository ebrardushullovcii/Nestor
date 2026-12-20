import path from "node:path";

// Koffi loads the library by native path, outside Electron's virtual ASAR filesystem.
export async function transcribeRuntime() {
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
