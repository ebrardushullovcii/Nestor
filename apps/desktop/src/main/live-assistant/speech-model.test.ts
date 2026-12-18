import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  installSpeechModel,
  speechModelFolder,
  speechModelReady,
} from "./speech-model";

test("Parakeet is the speech model and old engine choices are dropped from saved settings", () => {
  const old = LiveAssistantSettingsSchema.parse({
    transcription: { streaming: true, model: "fastconformer" },
    capture: { chunkSeconds: 4, language: "de" },
  });
  expect(old).not.toHaveProperty("transcription");
  expect(old.capture).not.toHaveProperty("language");
  expect(speechModelFolder("/profile")).toBe(
    speechModelFolder("/profile", "parakeet"),
  );
  expect(speechModelFolder("/profile", "overlap")).not.toBe(
    speechModelFolder("/profile"),
  );
});

test("corrupt downloads never activate a model and a failed install can be retried", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "speech-install-"));
  const fetch = vi.fn(() => Promise.resolve(new Response("bad digest")));
  vi.stubGlobal("fetch", fetch);
  try {
    const task = installSpeechModel(folder, "parakeet");
    expect(installSpeechModel(folder, "parakeet")).toBe(task);
    await expect(task).rejects.toThrow("verify");
    expect(speechModelReady(folder, "parakeet")).toBe(false);
    expect(await readdir(folder)).toEqual([]);
    await expect(installSpeechModel(folder, "parakeet")).rejects.toThrow(
      "verify",
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    await rm(folder, { recursive: true, force: true });
  }
});
