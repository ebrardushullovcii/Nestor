import {
  createCommandTranscriptionEngine,
  type LiveTranscriptionEngine,
} from "@nestor/ai-providers";
import type { LiveAssistantSettings } from "@nestor/contracts";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import type { LiveRoute } from "@nestor/live-assistant";

/** A machine-wide default command for development (e.g. Hex's CLI). */
const COMMAND_ENV = "NESTOR_INTERVIEW_LOCAL_STT_COMMAND";
const LABEL_ENV = "NESTOR_INTERVIEW_LOCAL_STT_LABEL";

// Desktop launches need not inherit a terminal's PATH. The Windows console
// launcher follows Hex updates and returns the transcript on stdout.
function installedHex(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  if (platform === "darwin") return "/Applications/Hex.app/Contents/MacOS/hex";
  if (platform === "win32" && env.APPDATA && win32.isAbsolute(env.APPDATA))
    return win32.join(env.APPDATA, "hex", "bin", "hex.com");
  return undefined;
}

function localCommand(
  engine: LiveAssistantSettings["transcription"]["engine"],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) {
  if (engine.command)
    return { command: engine.command, label: "Local command" };
  const command = env[COMMAND_ENV]?.trim();
  if (command)
    return { command, label: env[LABEL_ENV]?.trim() || "Local command" };
  const hex = installedHex(platform, env);
  if (!hex || !existsSync(hex)) return { label: "Local command" };
  return {
    command: `"${hex}" transcribe --language {language} {audio}`,
    label: platform === "darwin" ? "Hex · on this Mac" : "Hex · on this PC",
  };
}

/** Explicit commands win over a standard Hex install. */
export function buildTranscriptionRoute(
  settings: LiveAssistantSettings,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): LiveRoute<LiveTranscriptionEngine> {
  const engine = settings.transcription.engine;
  const { command, label } = localCommand(engine, env, platform);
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
