import { LiveAssistantSettingsSchema } from "@nestor/contracts";
import { createCommandTranscriptionEngine } from "@nestor/ai-providers";
import { existsSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";
import { buildTranscriptionRoute } from "./transcription-route";

vi.mock("node:fs", () => ({ existsSync: vi.fn() }));
vi.mock("@nestor/ai-providers", () => ({
  createCommandTranscriptionEngine: vi.fn(),
}));

const settings = LiveAssistantSettingsSchema.parse({});
const env = { APPDATA: String.raw`C:\Users\Test User\AppData\Roaming` };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(existsSync).mockReturnValue(true);
});

test.each([
  ["win32", env.APPDATA + String.raw`\hex\bin\hex.com`],
  ["darwin", "/Applications/Hex.app/Contents/MacOS/hex"],
] as const)(
  "finds Hex on %s and passes the selected language",
  (platform, path) => {
    expect(buildTranscriptionRoute(settings, env, platform).ok).toBe(true);
    expect(existsSync).toHaveBeenCalledWith(path);
    expect(createCommandTranscriptionEngine).toHaveBeenCalledWith(
      expect.objectContaining({
        command: `"${path}" transcribe --language {language} {audio}`,
      }),
    );
  },
);

test("missing Hex or missing AppData leaves transcription unconfigured", () => {
  expect(buildTranscriptionRoute(settings, {}, "win32").ok).toBe(false);
  expect(existsSync).not.toHaveBeenCalled();
  vi.mocked(existsSync).mockReturnValue(false);
  expect(buildTranscriptionRoute(settings, env, "win32").ok).toBe(false);
  expect(createCommandTranscriptionEngine).not.toHaveBeenCalled();
});

test("saved command takes priority over environment and both skip discovery", () => {
  const custom = LiveAssistantSettingsSchema.parse({
    transcription: { engine: { kind: "command", command: "custom {audio}" } },
  });
  const overrides = {
    ...env,
    NESTOR_INTERVIEW_LOCAL_STT_COMMAND: "fallback {audio}",
  };
  buildTranscriptionRoute(custom, overrides, "win32");
  buildTranscriptionRoute(settings, overrides, "win32");
  expect(
    vi
      .mocked(createCommandTranscriptionEngine)
      .mock.calls.map(([options]) => options.command),
  ).toEqual(["custom {audio}", "fallback {audio}"]);
  expect(existsSync).not.toHaveBeenCalled();
});
