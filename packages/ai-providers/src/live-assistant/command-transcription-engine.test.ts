import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { createCommandTranscriptionEngine } from "./command-transcription-engine";

const folders: string[] = [];

async function script(source: string): Promise<string> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "nestor-stt-test-"));
  folders.push(folder);
  const file = path.join(folder, "engine.mjs");
  await writeFile(file, source);
  return file;
}

const chunk = {
  speaker: "them" as const,
  mimeType: "audio/webm;codecs=opus",
  bytes: new Uint8Array([7, 7, 7]),
  language: "en",
};

async function run(source: string, args: string): Promise<string | null> {
  const file = await script(source);
  const engine = createCommandTranscriptionEngine({
    command: `"${process.execPath}" "${file}" ${args}`,
    timeoutMs: 10_000,
  });
  return engine.transcribe(chunk, new AbortController().signal);
}

afterEach(async () => {
  await Promise.all(
    folders
      .splice(0)
      .map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

describe("createCommandTranscriptionEngine", () => {
  test("fills placeholders and reads plain stdout", async () => {
    const source = `import { readFileSync } from "node:fs";
const [audio, language, source] = process.argv.slice(2);
console.log(audio.endsWith(".webm") + " " + readFileSync(audio).length + " " + language + " " + source);`;
    expect(await run(source, "{audio} {language} {source}")).toBe(
      "true 3 en them",
    );
  });

  test("reads JSON output and falls back to the output file", async () => {
    expect(
      await run(
        `console.log(JSON.stringify({ text: " hi there " }));`,
        "{audio}",
      ),
    ).toBe("hi there");
    const toFile = `import { writeFileSync } from "node:fs"; writeFileSync(process.argv[2], "from file");`;
    expect(await run(toFile, "{output}")).toBe("from file");
  });

  test("treats a 'no speech' exit as silence and still reports real failures", async () => {
    const silent = `console.error("hex: no speech was heard in the file"); process.exit(1);`;
    expect(await run(silent, "{audio}")).toBeNull();
    await expect(
      run(`console.error("model missing"); process.exit(2);`, "{audio}"),
    ).rejects.toThrow("model missing");
  });

  test("reports silence as null and removes the chunk afterwards", async () => {
    const leak = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(path.join(os.tmpdir(), "x"))} + ".nestor-probe", process.argv[2]);`;
    expect(await run(leak, "{audio}")).toBeNull();
    const probe = path.join(os.tmpdir(), "x.nestor-probe");
    const audio = await readFile(probe, "utf8");
    await rm(probe, { force: true });
    await expect(stat(audio)).rejects.toThrow();
  });
});
