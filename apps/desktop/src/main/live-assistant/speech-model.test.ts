import {
  LiveAssistantSettingsSchema,
  LiveSpeechModelSchema,
} from "@nestor/contracts";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import {
  installSpeechModel,
  speechModelFolder,
  speechModelReady,
} from "./speech-model";

test("existing profiles keep their command or FastConformer selection", () => {
  expect(LiveAssistantSettingsSchema.parse({}).transcription.streaming).toBe(
    false,
  );
  const old = LiveAssistantSettingsSchema.parse({
    transcription: { streaming: true },
  });
  expect(old.transcription.model).toBe("fastconformer");
  expect(speechModelFolder("/profile")).toBe(
    speechModelFolder("/profile", old.transcription.model),
  );
  expect(speechModelFolder("/profile", "parakeet")).not.toBe(
    speechModelFolder("/profile"),
  );
  expect(LiveSpeechModelSchema.safeParse("../model").success).toBe(false);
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
