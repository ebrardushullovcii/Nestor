import { describe, expect, it } from "vitest";
import {
  CompanionBuildInfoSchema,
  CompanionPairedBrowserSchema,
  NESTOR_COMPANION_REQUIRED_CAPABILITIES,
} from "./external-browser";

describe("external-browser companion contracts", () => {
  it("pins the required companion capability list", () => {
    expect(NESTOR_COMPANION_REQUIRED_CAPABILITIES).toEqual([
      "personSend.watch",
    ]);
  });

  it("parses legacy paired browser records without build-ID or capability fields", () => {
    const legacy = {
      id: "browser-legacy",
      name: "Google Chrome",
      browserFamily: "chrome" as const,
      profileDirectory: "Default",
      profileLabel: "Personal",
      connected: false,
      extensionVersion: "0.3.0",
      protocolCompatible: true,
      pairedAt: "2026-12-16T09:00:00.000Z",
      lastSeenAt: "2026-12-16T09:05:00.000Z",
      activeTabCount: 0,
    };

    expect(CompanionPairedBrowserSchema.parse(legacy)).toEqual(legacy);
  });

  it("validates bundled companion build-info.json payloads and rejects empty buildId", () => {
    const validPayload = {
      buildId: "a1b2c3d4e5f60718",
      extensionVersion: "0.3.0",
      capabilities: [...NESTOR_COMPANION_REQUIRED_CAPABILITIES],
    };

    expect(CompanionBuildInfoSchema.parse(validPayload)).toEqual(validPayload);

    const emptyBuildId = CompanionBuildInfoSchema.safeParse({
      ...validPayload,
      buildId: "",
    });
    expect(emptyBuildId.success).toBe(false);
    if (!emptyBuildId.success) {
      expect(emptyBuildId.error.issues.map((issue) => issue.path)).toEqual([
        ["buildId"],
      ]);
    }
  });
});
