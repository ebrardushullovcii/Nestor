import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  buildChromeExecutableCandidates,
  pathExists,
} from "../playwright-browser-runtime-utils";

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function markManagedChromeProfileExitedCleanly(
  userDataDir: string,
): Promise<void> {
  const preferencesPath = join(userDataDir, "Default", "Preferences");
  let preferencesText: string;

  try {
    preferencesText = await readFile(preferencesPath, "utf8");
  } catch {
    return;
  }

  try {
    const preferences: unknown = JSON.parse(preferencesText);
    if (!isJsonRecord(preferences)) {
      return;
    }

    const existingProfile = isJsonRecord(preferences.profile)
      ? preferences.profile
      : {};
    if (
      existingProfile.exit_type === "Normal" &&
      existingProfile.exited_cleanly === true
    ) {
      return;
    }

    const temporaryPath = `${preferencesPath}.nestor-clean-exit-${process.pid}`;
    await writeFile(
      temporaryPath,
      JSON.stringify({
        ...preferences,
        profile: {
          ...existingProfile,
          exit_type: "Normal",
          exited_cleanly: true,
        },
      }),
      "utf8",
    );
    try {
      await rename(temporaryPath, preferencesPath);
    } finally {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
    }
  } catch {
    // A malformed or temporarily locked Preferences file must not block the browser.
  }
}

export async function resolveChromeExecutable(
  explicitPath?: string,
): Promise<string> {
  for (const candidate of buildChromeExecutableCandidates(explicitPath)) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    "A Chrome executable was not found for the dedicated browser agent. Set NESTOR_CHROME_PATH to a local Chrome installation.",
  );
}
