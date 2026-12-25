import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { LiveAnswerModel } from "./answer-model";

type Request = Parameters<LiveAnswerModel["answer"]>[0];

const extensions = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
]);

// Emit one JSON message, encoding at most one image at a time. The CLI reads
// stdin with --input-format stream-json. No file paths or image data in argv.
function* claudeInput(
  text: string,
  images: NonNullable<Request["messages"][number]["images"]>,
) {
  yield '{"type":"user","message":{"role":"user","content":[';
  for (const [index, image] of images.entries()) {
    yield JSON.stringify({ type: "text", text: `Picture ${index + 1}:` }) + ",";
    const { buffer, byteOffset, byteLength } = image.bytes;
    const source = {
      type: "base64",
      media_type: image.mimeType,
      data: Buffer.from(buffer, byteOffset, byteLength).toString("base64"),
    };
    yield JSON.stringify({ type: "image", source }) + ",";
  }
  yield JSON.stringify({ type: "text", text }) + "]}}\n";
}

/** Pictures go beside the text, so each message names its own by number. */
function conversation({ system, messages }: Request) {
  let count = 0;
  const told = messages.map(({ role, text, images = [] }) => ({
    role,
    text,
    ...(images.length ? { pictures: images.map(() => ++count) } : {}),
  }));
  const note = count
    ? "\nPictures are numbered in the order they are attached. Each message lists those sent with it."
    : "";
  return system + note + "\n" + JSON.stringify(told);
}

export async function localCliInput(
  tool: "claude" | "codex",
  request: Request,
  cwd: string,
) {
  const images = request.messages.flatMap((m) => m.images ?? []);
  const text = conversation(request);
  if (!images.length) return { flags: [], input: [text] };
  if (images.some((image) => !extensions.has(image.mimeType)))
    throw new Error("Choose PNG, JPEG or WebP images.");
  if (tool === "claude")
    return {
      flags: ["--input-format", "stream-json"],
      input: claudeInput(text, images),
    };

  // codex exec expects paths. Use only generated names inside the private
  // request directory, which is removed on completion, abort or error.
  const flags: string[] = [];
  for (const [index, image] of images.entries()) {
    const name = `image-${index + 1}.${extensions.get(image.mimeType)}`;
    await writeFile(path.join(cwd, name), image.bytes, {
      flag: "wx",
      mode: 0o600,
      signal: request.signal,
    });
    flags.push("--image", name);
  }
  return { flags, input: [text] };
}
