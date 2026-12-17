// @vitest-environment jsdom

import {
  AiBehaviorPreferenceSchema,
  DailyRunStateSchema,
  JobFinderSettingsSchema,
  type DailyRunState,
  type JobFinderSettings,
} from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkflowPresetPicker } from "./workflow-preset-picker";
import {
  detectActiveWorkflowPreset,
  resolveWorkflowPresetPatch,
} from "./workflow-presets";

function makeSettings(
  overrides: Partial<JobFinderSettings> = {},
): JobFinderSettings {
  return JobFinderSettingsSchema.parse({
    resumeFormat: "pdf",
    resumeTemplateId: "classic_ats",
    fontPreset: "inter_requisite",
    appearanceTheme: "system",
    humanReviewRequired: true,
    allowAutoSubmitOverride: false,
    keepSessionAlive: true,
    applicationAutomationMode: "confirm_before_submit",
    writeResumesOnShortlist: true,
    ...overrides,
  });
}

function makeDailyRun(
  overrides: Partial<DailyRunState["schedule"]> = {},
): DailyRunState {
  return DailyRunStateSchema.parse({
    schedule: {
      enabled: false,
      cadence: "daily",
      timeLocal: "09:00",
      dailySendCap: null,
      minFit: null,
      postedWithin: "month",
      nextRunAt: null,
      lastRunAt: null,
      activeCycleId: null,
      ...overrides,
    },
    activeCycle: null,
    lastCycle: null,
    sentToday: 0,
    applyMode: "confirm_before_submit",
    effectiveMinFit: overrides.minFit ?? 65,
    paused: false,
    pauseReason: null,
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Dual-Persona Presets (ADR 0079 compliant)", () => {
  it("computes exact Apply at scale and Curated high-craft patches without imposing an implicit daily send cap", () => {
    const onboardingScale = resolveWorkflowPresetPatch("apply_at_scale", {
      surface: "onboarding",
      currentResumeApproach: "balanced",
    });
    expect(onboardingScale).toEqual({
      applicationDefaults: { applicationAutomationMode: "autonomous_submit" },
      aiBehavior: {
        aiBehavior: { jobSearch: { selectivity: "balanced" } },
        resumeApproach: "balanced",
      },
      dailyRun: { enabled: true, minFit: 65 },
      resumeApproach: "balanced",
    });
    expect("dailySendCap" in onboardingScale.dailyRun).toBe(false);

    // In Settings, Apply at scale preserves the user's current tailoring choice
    // even before async profile goals finish loading (currentResumeApproach: null).
    const settingsScaleUnloaded = resolveWorkflowPresetPatch("apply_at_scale", {
      surface: "settings",
      currentResumeApproach: null,
    });
    expect(settingsScaleUnloaded.resumeApproach).toBeUndefined();
    expect(settingsScaleUnloaded.aiBehavior.resumeApproach).toBeUndefined();

    const settingsScale = resolveWorkflowPresetPatch("apply_at_scale", {
      surface: "settings",
      currentResumeApproach: "conservative",
    });
    expect(settingsScale.resumeApproach).toBeUndefined();
    expect(settingsScale.aiBehavior.resumeApproach).toBeUndefined();
    expect(settingsScale.dailyRun).toEqual({
      enabled: true,
      minFit: 65,
    });
    expect("dailySendCap" in settingsScale.dailyRun).toBe(false);

    // Curated high-craft uses Tailored (balanced) by default, and preserves Light (conservative).
    const curatedDefault = resolveWorkflowPresetPatch("curated_high_craft", {
      surface: "settings",
      currentResumeApproach: "aggressive",
    });
    expect(curatedDefault.resumeApproach).toBe("balanced");
    expect(curatedDefault.applicationDefaults.applicationAutomationMode).toBe(
      "confirm_before_submit",
    );
    expect(curatedDefault.dailyRun).toEqual({
      enabled: false,
      minFit: 85,
    });
    expect("dailySendCap" in curatedDefault.dailyRun).toBe(false);

    const curatedKeepLight = resolveWorkflowPresetPatch("curated_high_craft", {
      surface: "settings",
      currentResumeApproach: "conservative",
    });
    expect(curatedKeepLight.resumeApproach).toBe("conservative");
  });

  it("derives active preset purely from editable settings with zero mode locks and regardless of optional dailySendCap", () => {
    expect(
      detectActiveWorkflowPreset({
        settings: makeSettings({
          applicationAutomationMode: "autonomous_submit",
          aiBehavior: AiBehaviorPreferenceSchema.parse({
            jobSearch: { selectivity: "balanced" },
          }),
        }),
        dailyRun: makeDailyRun({
          enabled: true,
          minFit: 65,
          dailySendCap: null,
        }),
        currentResumeApproach: "aggressive",
      }),
    ).toBe("apply_at_scale");

    // An explicit user-set numeric dailySendCap is preserved without breaking preset detection.
    expect(
      detectActiveWorkflowPreset({
        settings: makeSettings({
          applicationAutomationMode: "autonomous_submit",
          aiBehavior: AiBehaviorPreferenceSchema.parse({
            jobSearch: { selectivity: "balanced" },
          }),
        }),
        dailyRun: makeDailyRun({
          enabled: true,
          minFit: 65,
          dailySendCap: 15,
        }),
        currentResumeApproach: "aggressive",
      }),
    ).toBe("apply_at_scale");

    // Editing any preset-owned setting (e.g. minFit changed from 65 to 75) immediately clears preset match.
    expect(
      detectActiveWorkflowPreset({
        settings: makeSettings({
          applicationAutomationMode: "autonomous_submit",
          aiBehavior: AiBehaviorPreferenceSchema.parse({
            jobSearch: { selectivity: "balanced" },
          }),
        }),
        dailyRun: makeDailyRun({
          enabled: true,
          minFit: 75,
          dailySendCap: null,
        }),
        currentResumeApproach: "aggressive",
      }),
    ).toBeNull();

    // While dailyRun is still loading (null), never flash an Active preset match.
    expect(
      detectActiveWorkflowPreset({
        settings: makeSettings({
          applicationAutomationMode: "autonomous_submit",
          aiBehavior: AiBehaviorPreferenceSchema.parse({
            jobSearch: { selectivity: "balanced" },
          }),
        }),
        dailyRun: null,
        currentResumeApproach: "aggressive",
      }),
    ).toBeNull();

    expect(
      detectActiveWorkflowPreset({
        settings: makeSettings({
          applicationAutomationMode: "confirm_before_submit",
          aiBehavior: AiBehaviorPreferenceSchema.parse({
            jobSearch: { selectivity: "best_matches" },
          }),
          writeResumesOnShortlist: true,
        }),
        dailyRun: makeDailyRun({
          enabled: false,
          minFit: 85,
          dailySendCap: null,
        }),
        currentResumeApproach: "balanced",
      }),
    ).toBe("curated_high_craft");
  });

  it("applies Apply at scale in Settings without overwriting existing tailoring choice and updates Daily run", async () => {
    const previous = window.nestor;
    const dailyRunUpdate = vi.fn(
      (input: Partial<DailyRunState["schedule"]>) =>
        Promise.resolve(makeDailyRun(input)),
    );
    const jobsRun = vi.fn((name: string) => {
      if (name === "get_profile_goals") {
        return Promise.resolve({ tailoringMode: "balanced" });
      }
      return Promise.resolve(null);
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        jobs: {
          run: jobsRun,
          onChange: () => () => undefined,
        },
        dailyRun: {
          getState: () => Promise.resolve(makeDailyRun()),
          update: dailyRunUpdate,
          onChange: () => () => undefined,
        },
      },
    });
    const onUpdateApplicationDefaults = vi.fn(() => Promise.resolve(true));
    const onUpdateWorkspaceBehavior = vi.fn(() => Promise.resolve(true));
    const onUpdateAiBehavior = vi.fn(() => Promise.resolve(true));

    try {
      render(
        <WorkflowPresetPicker
          onUpdateAiBehavior={onUpdateAiBehavior}
          onUpdateApplicationDefaults={onUpdateApplicationDefaults}
          onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
          settings={makeSettings()}
          surface="settings"
        />,
      );

      // Wait for profile goals load so current tailoring choice is detected.
      await waitFor(() =>
        expect(jobsRun).toHaveBeenCalledWith("get_profile_goals", {}),
      );

      // Presets use button aria-pressed, never role="radio".
      expect(screen.queryAllByRole("radio")).toHaveLength(0);

      fireEvent.click(
        screen.getByRole("button", {
          name: /Apply at scale \(minimal effort\)/,
        }),
      );

      await waitFor(() => {
        expect(onUpdateApplicationDefaults).toHaveBeenCalledWith({
          applicationAutomationMode: "autonomous_submit",
        });
        expect(onUpdateWorkspaceBehavior).not.toHaveBeenCalled();
        expect(onUpdateAiBehavior).toHaveBeenCalledWith({
          aiBehavior: { jobSearch: { selectivity: "balanced" } },
        });
        expect(dailyRunUpdate).toHaveBeenCalledWith({
          enabled: true,
          minFit: 65,
        });
      });
      expect(
        await screen.findByText(/Every setting stays freely editable/),
      ).toBeTruthy();
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });

  it("applies Curated high-craft and Apply at scale directly via jobs + dailyRun bridges in Onboarding", async () => {
    const previous = window.nestor;
    let currentSettings = makeSettings();
    const dailyRunUpdate = vi.fn(
      (input: Partial<DailyRunState["schedule"]>) =>
        Promise.resolve(makeDailyRun(input)),
    );
    const jobsCalls: Array<{ name: string; input: unknown }> = [];
    const jobsRun = vi.fn((name: string, input: unknown) => {
      jobsCalls.push({ name, input });
      if (name === "get_settings") return Promise.resolve(currentSettings);
      if (name === "get_profile_goals")
        return Promise.resolve({ tailoringMode: "balanced" });
      if (name === "patch_settings") {
        const fields = (input as { fields?: Record<string, unknown> }).fields;
        if (fields?.applicationAutomationMode) {
          currentSettings = makeSettings({
            ...currentSettings,
            applicationAutomationMode:
              fields.applicationAutomationMode as JobFinderSettings["applicationAutomationMode"],
          });
        }
        return Promise.resolve(currentSettings);
      }
      if (name === "set_resume_approach") {
        return Promise.resolve({ settings: currentSettings, goals: {} });
      }
      return Promise.resolve(null);
    });
    Object.defineProperty(window, "nestor", {
      configurable: true,
      value: {
        jobs: {
          run: jobsRun,
          onChange: () => () => undefined,
        },
        dailyRun: {
          getState: () => Promise.resolve(makeDailyRun()),
          update: dailyRunUpdate,
          onChange: () => () => undefined,
        },
      },
    });

    try {
      render(<WorkflowPresetPicker surface="onboarding" />);
      await waitFor(() =>
        expect(jobsRun).toHaveBeenCalledWith("get_settings", {}),
      );

      // In Onboarding, Apply at scale sets Tailored (balanced) + Daily run;
      // Aggressive remains strictly opt-in because it requires draft approval.
      fireEvent.click(
        screen.getByRole("button", {
          name: /Apply at scale \(minimal effort\)/,
        }),
      );
      await waitFor(() => {
        expect(jobsCalls).toContainEqual({
          name: "set_resume_approach",
          input: { approach: "balanced" },
        });
        expect(dailyRunUpdate).toHaveBeenCalledWith({
          enabled: true,
          minFit: 65,
        });
      });

      // Clicking Curated high-craft switches cleanly to Fill in for me, 85+, Tailored (no implicit cap).
      fireEvent.click(
        screen.getByRole("button", {
          name: /Curated high-craft \(review before sending\)/,
        }),
      );
      await waitFor(() => {
        expect(jobsCalls).toContainEqual({
          name: "set_resume_approach",
          input: { approach: "balanced" },
        });
        expect(dailyRunUpdate).toHaveBeenCalledWith({
          enabled: false,
          minFit: 85,
        });
      });
    } finally {
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: previous,
      });
    }
  });
});
