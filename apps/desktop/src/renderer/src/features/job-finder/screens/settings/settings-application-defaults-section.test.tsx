// @vitest-environment jsdom

import type {
  JobFinderSettings,
  UpdateApplicationDefaultsInput,
} from "@nestor/contracts";
import { JobFinderSettingsSchema } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { JOB_FINDER_ROUTE_PATHS } from "../../lib/job-finder-route-hrefs";
import { SettingsApplicationDefaultsSection } from "./settings-application-defaults-section";

function parseSettings(
  overrides: Partial<JobFinderSettings> = {},
): JobFinderSettings {
  return JobFinderSettingsSchema.parse({
    allowAutoSubmitOverride: false,
    fontPreset: "inter_requisite",
    humanReviewRequired: true,
    resumeFormat: "pdf",
    resumeTemplateId: "classic_ats",
    ...overrides,
  });
}

function chooseDisplayFont() {
  fireEvent.keyDown(screen.getByLabelText("Resume font"), { key: "ArrowDown" });
  fireEvent.click(screen.getByRole("option", { name: "Display sans" }));
}

describe("SettingsApplicationDefaultsSection", () => {
  beforeEach(() => {
    // jsdom has no layout, and the select popup scrolls its active item.
    Element.prototype.scrollIntoView = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("holds the resume look beside the resume level, with the files pointer to Profile", () => {
    render(
      <SettingsApplicationDefaultsSection
        availableResumeTemplates={[]}
        onUpdateApplicationDefaults={vi.fn()}
        settings={parseSettings()}
      />,
      { wrapper: MemoryRouter },
    );

    expect(screen.getByText("Resumes")).toBeTruthy();
    // The pointer to where the resume itself lives sits with the section it
    // concerns, not in the page header.
    expect(
      screen.getByRole("link", { name: "Profile" }).getAttribute("href"),
    ).toBe(JOB_FINDER_ROUTE_PATHS.profile);
    expect(
      screen.queryByRole("radio", { name: /Use my original resume unchanged/ }),
    ).toBeNull();
    expect(
      screen.getByRole("group", { name: "Default resume template" }),
    ).toBeTruthy();
    // Nothing to save: no button.
    expect(
      screen.queryByRole("button", { name: "Save resume look" }),
    ).toBeNull();
  });

  it("saves template and font as soon as one is picked", async () => {
    const onUpdateApplicationDefaults = vi.fn<
      (input: UpdateApplicationDefaultsInput) => Promise<void>
    >(() => Promise.resolve());
    render(
      <SettingsApplicationDefaultsSection
        availableResumeTemplates={[]}
        onUpdateApplicationDefaults={onUpdateApplicationDefaults}
        settings={parseSettings()}
      />,
      { wrapper: MemoryRouter },
    );

    // Picking saves; there is no staged Save step anymore.
    chooseDisplayFont();

    await waitFor(() =>
      expect(onUpdateApplicationDefaults).toHaveBeenCalledTimes(1),
    );
    expect(onUpdateApplicationDefaults).toHaveBeenCalledWith({
      fontPreset: "space_grotesk_display",
      resumeTemplateId: "classic_ats",
    });
    await waitFor(() =>
      expect(screen.getByText("Resume look saved.")).toBeTruthy(),
    );
    expect(screen.queryByText("No unsaved changes.")).toBeNull();
  });

  it("keeps a failed pick on screen and retries it", async () => {
    const onUpdateApplicationDefaults = vi
      .fn<(input: UpdateApplicationDefaultsInput) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    render(
      <SettingsApplicationDefaultsSection
        availableResumeTemplates={[]}
        onUpdateApplicationDefaults={onUpdateApplicationDefaults}
        settings={parseSettings()}
      />,
      { wrapper: MemoryRouter },
    );

    chooseDisplayFont();
    const retry = await screen.findByRole("button", {
      name: "Retry resume look",
    });
    fireEvent.click(retry);
    await waitFor(() =>
      expect(onUpdateApplicationDefaults).toHaveBeenCalledTimes(2),
    );
    expect(onUpdateApplicationDefaults).toHaveBeenLastCalledWith({
      fontPreset: "space_grotesk_display",
      resumeTemplateId: "classic_ats",
    });
    await waitFor(() =>
      expect(screen.getByText("Resume look saved.")).toBeTruthy(),
    );
  });

  it("is the one home of when a resume gets written: the switch saves when flipped", async () => {
    const onUpdateWorkspaceBehavior = vi.fn(() => Promise.resolve(true));
    render(
      <SettingsApplicationDefaultsSection
        availableResumeTemplates={[]}
        onUpdateApplicationDefaults={vi.fn()}
        onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
        settings={parseSettings()}
      />,
      { wrapper: MemoryRouter },
    );
    const toggle = screen.getByRole("switch", {
      name: "Write resumes when I shortlist",
    });
    const before = toggle.getAttribute("aria-checked") === "true";
    fireEvent.click(toggle);
    expect(onUpdateWorkspaceBehavior).toHaveBeenCalledWith({
      writeResumesOnShortlist: !before,
    });
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe(String(!before)),
    );
  });

  describe("resume level", () => {
    function stubGoals(tailoringMode: string) {
      const listeners = new Set<(change: { cause: string }) => void>();
      const run = vi.fn((name: string) =>
        Promise.resolve(name === "get_profile_goals" ? { tailoringMode } : null),
      );
      Object.defineProperty(window, "nestor", {
        configurable: true,
        value: {
          jobs: {
            run,
            onChange: (listener: (change: { cause: string }) => void) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          },
        },
      });
      return {
        run,
        change: (cause: string) => {
          for (const listener of listeners) listener({ cause });
        },
      };
    }
    const checked = (name: RegExp) =>
      screen.getByRole("radio", { name }).getAttribute("aria-checked");

    it("offers the four levels here with the saved one picked", async () => {
      stubGoals("balanced");
      render(
        <SettingsApplicationDefaultsSection
          availableResumeTemplates={[]}
          onUpdateApplicationDefaults={vi.fn()}
          onUpdateResumeApproach={vi.fn()}
          settings={parseSettings()}
        />,
        { wrapper: MemoryRouter },
      );

      expect(
        await screen.findByRole("radiogroup", { name: "Resume level" }),
      ).toBeTruthy();
      expect(checked(/^Original/)).toBe("false");
      expect(checked(/^Light/)).toBe("false");
      expect(checked(/^Tailored/)).toBe("true");
      expect(checked(/^Aggressive/)).toBe("false");
      // The level and the look are one section now.
      expect(
        screen.getByRole("group", { name: "Default resume template" }),
      ).toBeTruthy();
      expect(document.getElementById("settings-resume-level")).toBeTruthy();
    });

    it("shows Original picked when the saved mode keeps the imported file", async () => {
      stubGoals("balanced");
      render(
        <SettingsApplicationDefaultsSection
          availableResumeTemplates={[]}
          onUpdateApplicationDefaults={vi.fn()}
          onUpdateResumeApproach={vi.fn()}
          settings={parseSettings({ resumeApplicationMode: "original_resume" })}
        />,
        { wrapper: MemoryRouter },
      );
      await screen.findByRole("radiogroup", { name: "Resume level" });
      expect(checked(/^Original/)).toBe("true");
      expect(checked(/^Tailored/)).toBe("false");
    });

    it("saves Aggressive at once and warns, then shows a level saved elsewhere", async () => {
      const goals = stubGoals("balanced");
      const onUpdateResumeApproach = vi.fn(() => Promise.resolve(true));
      render(
        <SettingsApplicationDefaultsSection
          availableResumeTemplates={[]}
          onUpdateApplicationDefaults={vi.fn()}
          onUpdateResumeApproach={onUpdateResumeApproach}
          settings={parseSettings()}
        />,
        { wrapper: MemoryRouter },
      );
      fireEvent.click(await screen.findByRole("radio", { name: /^Aggressive/ }));

      expect(onUpdateResumeApproach).toHaveBeenCalledWith("aggressive");
      expect(checked(/^Aggressive/)).toBe("true");
      expect(screen.getByText(/never saved to your Profile/)).toBeTruthy();

      // The Assistant (or guided setup) sets Light: Settings follows.
      goals.run.mockImplementation((name: string) =>
        Promise.resolve(
          name === "get_profile_goals" ? { tailoringMode: "conservative" } : null,
        ),
      );
      goals.change("profile");
      await waitFor(() => expect(checked(/^Light/)).toBe("true"));
    });

    it("goes back to the saved level when the save fails", async () => {
      stubGoals("balanced");
      render(
        <SettingsApplicationDefaultsSection
          availableResumeTemplates={[]}
          onUpdateApplicationDefaults={vi.fn()}
          onUpdateResumeApproach={vi.fn(() => Promise.resolve(false))}
          settings={parseSettings()}
        />,
        { wrapper: MemoryRouter },
      );
      fireEvent.click(await screen.findByRole("radio", { name: /^Light/ }));
      await waitFor(() =>
        expect(screen.getByText(/This was not saved/)).toBeTruthy(),
      );
      expect(checked(/^Tailored/)).toBe("true");
    });
  });
});
