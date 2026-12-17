import { describe, expect, it } from "vitest";
import {
  CompanionBuildInfoSchema,
  CompanionPairedBrowserSchema,
  CompanionStatusSchema,
  NESTOR_COMPANION_REQUIRED_CAPABILITIES,
} from "./external-browser";

describe("external-browser companion contracts", () => {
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

  it("parses paired browser and status records with build-ID, capabilities, and updateRequired metadata", () => {
    const status = CompanionStatusSchema.parse({
      relayRunning: true,
      relayPort: 19978,
      extensionAvailable: true,
      expectedExtensionBuildId: "0123456789abcdef",
      pairing: null,
      pairedBrowsers: [
        {
          id: "browser-1",
          name: "Google Chrome",
          browserFamily: "chrome",
          profileDirectory: "Default",
          profileLabel: "Personal",
          connected: true,
          extensionVersion: "0.3.0",
          extensionBuildId: "fedcba9876543210",
          capabilities: [...NESTOR_COMPANION_REQUIRED_CAPABILITIES],
          protocolCompatible: true,
          updateRequired: true,
          updateReason: "The loaded Nestor Companion build is out of date.",
          pairedAt: "2026-12-16T09:00:00.000Z",
          lastSeenAt: "2026-12-17T10:00:00.000Z",
          activeTabCount: 1,
        },
      ],
      detectedProfiles: [],
      pinnedBrowserId: "browser-1",
      pinnedBrowserOnline: true,
    });

    expect(status.expectedExtensionBuildId).toBe("0123456789abcdef");
    expect(status.pairedBrowsers[0]?.updateRequired).toBe(true);
    expect(status.pairedBrowsers[0]?.capabilities).toEqual([
      "personSend.watch",
    ]);
  });

  it("validates bundled companion build-info.json payloads", () => {
    const info = CompanionBuildInfoSchema.parse({
      buildId: "a1b2c3d4e5f60718",
      extensionVersion: "0.3.0",
      capabilities: ["personSend.watch"],
    });
    expect(info.buildId).toBe("a1b2c3d4e5f60718");
    expect(() =>
      CompanionBuildInfoSchema.parse({
        buildId: "",
        extensionVersion: "0.3.0",
        capabilities: [],
      }),
    ).toThrow();
  });
});
