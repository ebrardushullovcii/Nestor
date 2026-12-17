import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CompanionBuildInfoSchema,
  NESTOR_COMPANION_REQUIRED_CAPABILITIES,
  type CompanionBuildInfo,
  type CompanionPairedBrowser,
} from "@nestor/contracts";

export function readCompanionBuildInfoFile(
  filePath: string,
): CompanionBuildInfo | null {
  try {
    const raw = readFileSync(filePath, "utf8");
    const decoded: unknown = JSON.parse(raw);
    const parsed = CompanionBuildInfoSchema.safeParse(decoded);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function readCompanionBuildInfo(
  extensionDir: string,
): CompanionBuildInfo | null {
  return readCompanionBuildInfoFile(join(extensionDir, "build-info.json"));
}

export function readCompanionBuildInfoFromCandidates(
  candidates: readonly string[],
): CompanionBuildInfo | null {
  for (const candidate of candidates) {
    const info = readCompanionBuildInfoFile(candidate);
    if (info) return info;
  }
  return null;
}

export function isUnknownCompanionMethodError(error: unknown): boolean {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    (error as { code?: unknown }).code === "unknown_method"
  )
    return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\bunknown method\b/iu.test(message);
}

export function evaluateCompanionBrowserUpdate(input: {
  browser: CompanionPairedBrowser;
  connected: boolean;
  expected: CompanionBuildInfo | null;
  unsupportedMethods?: ReadonlySet<string> | undefined;
}): { updateRequired: boolean; updateReason: string | null } {
  const { browser, connected, expected, unsupportedMethods } = input;
  if (!connected) {
    return { updateRequired: false, updateReason: null };
  }
  if (!browser.protocolCompatible) {
    return {
      updateRequired: true,
      updateReason: "The Nestor Companion protocol version is out of date.",
    };
  }
  if (unsupportedMethods && unsupportedMethods.size > 0) {
    return {
      updateRequired: true,
      updateReason: `Missing required extension support: ${[...unsupportedMethods].join(", ")}.`,
    };
  }
  const requiredCapabilities = [
    ...new Set([
      ...NESTOR_COMPANION_REQUIRED_CAPABILITIES,
      ...(expected?.capabilities ?? []),
    ]),
  ];
  const advertised = new Set(browser.capabilities ?? []);
  const missingCapabilities = requiredCapabilities.filter(
    (capability) => !advertised.has(capability),
  );
  if (missingCapabilities.length > 0) {
    return {
      updateRequired: true,
      updateReason: `Missing required extension support: ${missingCapabilities.join(", ")}.`,
    };
  }
  if (expected?.buildId) {
    if (!browser.extensionBuildId) {
      return {
        updateRequired: true,
        updateReason:
          "The loaded Nestor Companion is an older build without version tracking.",
      };
    }
    if (browser.extensionBuildId !== expected.buildId) {
      return {
        updateRequired: true,
        updateReason: "The loaded Nestor Companion build is out of date.",
      };
    }
  }
  return { updateRequired: false, updateReason: null };
}
