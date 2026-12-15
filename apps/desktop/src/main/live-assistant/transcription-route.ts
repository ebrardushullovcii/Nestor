import {
  createCommandTranscriptionEngine,
  type LiveTranscriptionEngine,
} from "@nestor/ai-providers";
import type { LiveAssistantSettings } from "@nestor/contracts";
import { existsSync } from "node:fs";
import type { LiveRoute } from "@nestor/live-assistant";

/** A machine-wide default command for development (e.g. Hex's CLI). */
const COMMAND_ENV = "NESTOR_INTERVIEW_LOCAL_STT_COMMAND";
const LABEL_ENV = "NESTOR_INTERVIEW_LOCAL_STT_LABEL";

// Launching from Finder does not inherit the user's Homebrew PATH.
const HEX = "/Applications/Hex.app/Contents/MacOS/hex";

function localCommand(
  engine: LiveAssistantSettings["transcription"]["engine"],
  env: NodeJS.ProcessEnv,
) {
  const override = engine.command || env[COMMAND_ENV]?.trim();
  const useHex = !override && process.platform === "darwin" && existsSync(HEX);
  const command = useHex
    ? `"${HEX}" transcribe --language {language} {audio}`
    : override;
  const label = useHex
    ? "Hex · on this Mac"
    : (!engine.command && env[LABEL_ENV]?.trim()) || "Local command";
  return { command, label };
}

/** Explicit commands win. A standard Mac install needs no shell configuration. */
export function buildTranscriptionRoute(
  settings: LiveAssistantSettings,
  env: NodeJS.ProcessEnv = process.env,
): LiveRoute<LiveTranscriptionEngine> {
  const engine = settings.transcription.engine;
  const { command, label } = localCommand(engine, env);
  if (!command)
    return {
      ok: false,
      label,
      detail:
        "Set up transcription in Settings. You can still type or share a screenshot.",
    };
  try {
    return {
      ok: true,
      label,
      value: createCommandTranscriptionEngine({
        command,
        timeoutMs: engine.timeoutMs,
        label,
      }),
    };
  } catch (error) {
    return {
      ok: false,
      label,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
