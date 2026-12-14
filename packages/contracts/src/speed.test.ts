import { describe, expect, it } from "vitest";
import {
  EMBEDDED_BROWSER_MAX_WORKING_TABS,
  JobFinderSettingsSchema,
  SPEED_LEVELS,
  SPEED_LIMIT_BOUNDS,
  SPEED_MAX_ACTIVE_BROWSER_TABS,
  SpeedCustomLimitsSchema,
  UpdateWorkspaceBehaviorInputSchema,
  hasCustomSpeedLimits,
  resolveSpeedLimits,
  speedLevelPages,
  speedLimitsPages,
} from "./index";

describe("speed limits contract", () => {
  it("matches the embedded browser active working-tab ceiling", () => {
    expect(SPEED_MAX_ACTIVE_BROWSER_TABS).toBe(
      EMBEDDED_BROWSER_MAX_WORKING_TABS,
    );
    expect(SPEED_LIMIT_BOUNDS.applyAtOnce.max).toBe(
      EMBEDDED_BROWSER_MAX_WORKING_TABS,
    );
  });

  it("resolves presets unchanged when no custom overrides are saved", () => {
    expect(resolveSpeedLimits({})).toEqual({
      ...SPEED_LEVELS.standard,
      level: "standard",
      custom: false,
    });
    expect(resolveSpeedLimits({ speedLevel: "faster" })).toEqual({
      ...SPEED_LEVELS.faster,
      level: "faster",
      custom: false,
    });
    expect(resolveSpeedLimits({ speedLevel: "maximum" })).toEqual({
      ...SPEED_LEVELS.maximum,
      level: "maximum",
      custom: false,
    });
    expect(hasCustomSpeedLimits({})).toBe(false);
    expect(
      hasCustomSpeedLimits({
        speedLimits: { searchPages: null, applyAtOnce: null, waitingPages: null },
      }),
    ).toBe(false);
  });

  it("merges partial custom counts over the active preset and allows zero waiting tabs", () => {
    const resolved = resolveSpeedLimits({
      speedLevel: "standard",
      speedLimits: { applyAtOnce: 12, waitingPages: 0 },
    });
    expect(resolved).toEqual({
      level: "standard",
      custom: true,
      label: "Custom",
      searchPages: SPEED_LEVELS.standard.searchPages,
      applyAtOnce: 12,
      waitingPages: 0,
      fitRequests: SPEED_LEVELS.standard.fitRequests,
    });
    expect(hasCustomSpeedLimits({ speedLimits: { waitingPages: 0 } })).toBe(
      true,
    );
  });

  it("caps simultaneous active browser pages at the 16-tab browser ceiling in memory estimates", () => {
    expect(speedLevelPages("standard")).toBe(9);
    expect(speedLevelPages("faster")).toBe(16);
    expect(speedLevelPages("maximum")).toBe(24);
    expect(
      speedLimitsPages({ searchPages: 10, applyAtOnce: 16, waitingPages: 8 }),
    ).toBe(24);
  });

  it("validates exact count bounds and accepts null to clear overrides", () => {
    expect(
      SpeedCustomLimitsSchema.parse({
        searchPages: 10,
        applyAtOnce: 16,
        waitingPages: 0,
      }),
    ).toEqual({ searchPages: 10, applyAtOnce: 16, waitingPages: 0 });
    expect(() =>
      SpeedCustomLimitsSchema.parse({ searchPages: 0 }),
    ).toThrow();
    expect(() =>
      SpeedCustomLimitsSchema.parse({ searchPages: 11 }),
    ).toThrow();
    expect(() =>
      SpeedCustomLimitsSchema.parse({ applyAtOnce: 17 }),
    ).toThrow();
    expect(() =>
      SpeedCustomLimitsSchema.parse({ waitingPages: -1 }),
    ).toThrow();
    expect(() =>
      SpeedCustomLimitsSchema.parse({ waitingPages: 41 }),
    ).toThrow();
    expect(
      UpdateWorkspaceBehaviorInputSchema.parse({ speedLimits: null }),
    ).toEqual({ speedLimits: null });
    const parsedSettings = JobFinderSettingsSchema.parse({
      resumeFormat: "pdf",
      resumeTemplateId: "classic_ats",
      fontPreset: "inter_requisite",
      humanReviewRequired: true,
      allowAutoSubmitOverride: false,
      speedLimits: {},
    });
    expect(parsedSettings.speedLimits).toEqual({
      searchPages: null,
      applyAtOnce: null,
      waitingPages: null,
    });
  });
});
