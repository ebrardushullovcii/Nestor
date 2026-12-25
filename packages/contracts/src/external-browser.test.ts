import { describe, expect, it } from "vitest";
import {
  CompanionBuildInfoSchema,
  CompanionPairedBrowserSchema,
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

  it("rejects empty buildId in bundled companion build-info.json payloads", () => {
    expect(() =>
      CompanionBuildInfoSchema.parse({
        buildId: "",
        extensionVersion: "0.3.0",
        capabilities: [],
      }),
    ).toThrow();
  });
});
