// @vitest-environment jsdom

import type {
  JobFinderSettings,
  UpdateAiBehaviorInput,
} from "@nestor/contracts";
import { JobFinderSettingsSchema } from "@nestor/contracts";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsApplyingWritingSection } from "./settings-applying-writing-section";

/**
 * What an application writes, under Applying. Each choice saves only the
 * applying/cover-letter slice, so it can never overwrite an AI behavior
 * edit (or be overwritten by one).
 */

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

function renderSection(
  onUpdateAiBehavior: (input: UpdateAiBehaviorInput) => Promise<boolean>,
  settings = parseSettings(),
) {
  return render(
    <SettingsApplyingWritingSection
      onUpdateAiBehavior={onUpdateAiBehavior}
      settings={settings}
    />,
  );
}

afterEach(() => {
  cleanup();
});

describe("SettingsApplyingWritingSection", () => {
  it("shows the writing choices with the defaults selected", () => {
    renderSection(vi.fn(() => Promise.resolve(true)));

    const checked = (name: RegExp) =>
      screen.getByRole("radio", { name }).getAttribute("aria-checked");
    expect(checked(/Only when required/)).toBe("true");
    expect(checked(/^Short/)).toBe("true");
    expect(screen.getByTestId("settings-ai-cover-letter-style")).toBeTruthy();
  });

  it("sends only the applying slice with each choice", async () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    renderSection(onUpdateAiBehavior);

    fireEvent.click(
      screen.getByRole("radio", { name: /Whenever there is room/ }),
    );

    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(1));
    // No profileAssistant or jobSearch fields ride along.
    expect(onUpdateAiBehavior.mock.calls[0]?.[0].aiBehavior).toEqual({
      applying: expect.objectContaining({
        coverLetterPolicy: "when_possible",
      }) as unknown,
    });
    await waitFor(() =>
      expect(screen.getByText(/Applying writing saved/)).toBeTruthy(),
    );
  });

  it("saves typed text when the person leaves the field, trimmed", async () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    renderSection(onUpdateAiBehavior);

    const language = screen.getByPlaceholderText(
      /Leave empty to match the job posting/i,
    );
    fireEvent.change(language, { target: { value: "  German  " } });
    fireEvent.change(
      screen.getByPlaceholderText(/Paste a letter you wrote yourself/i),
      { target: { value: "   " } },
    );
    // Not on every keystroke.
    expect(onUpdateAiBehavior).not.toHaveBeenCalled();
    fireEvent.blur(language);

    expect(onUpdateAiBehavior).toHaveBeenCalledTimes(1);
    expect(onUpdateAiBehavior.mock.calls[0]?.[0]).toMatchObject({
      coverLetter: {
        tone: "plain_professional",
        length: "standard",
        language: "German",
        sample: null,
      },
    });
    await waitFor(() =>
      expect(screen.getByText(/Applying writing saved/)).toBeTruthy(),
    );
  });

  it("saves typed text still waiting for its pause when Settings closes", () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    const view = renderSection(onUpdateAiBehavior);
    fireEvent.change(
      screen.getByPlaceholderText(/Leave empty to match the job posting/i),
      { target: { value: "Dutch" } },
    );
    expect(onUpdateAiBehavior).not.toHaveBeenCalled();
    // Navigating away unmounts the section before the pause ends.
    view.unmount();
    expect(onUpdateAiBehavior).toHaveBeenCalledTimes(1);
    expect(onUpdateAiBehavior.mock.calls[0]?.[0]).toMatchObject({
      coverLetter: { language: "Dutch" },
    });
  });

  it("shows the saved choice rather than the default", () => {
    renderSection(
      vi.fn(() => Promise.resolve(true)),
      parseSettings({
        coverLetter: {
          tone: "direct",
          length: "short",
          language: "Dutch",
          sample: null,
        },
      }),
    );

    expect(screen.getByDisplayValue("Dutch")).toBeTruthy();
    expect(screen.getByText(/Direct and brief/i)).toBeTruthy();
  });

  it("leads with the common choices; declarations and letter style wait closed, saying where they stand", () => {
    renderSection(vi.fn(() => Promise.resolve(true)));
    const closed = [...document.querySelectorAll("details")];
    expect(closed).toHaveLength(2);
    expect(closed.every((details) => !details.open)).toBe(true);
    expect(
      screen.getByText(/^Declarations it may tick for you: \d of \d allowed$/u),
    ).toBeTruthy();
    expect(screen.getByText(/^How a letter reads/u)).toBeTruthy();
    // The common choices are out in the open.
    expect(
      screen
        .getByRole("radiogroup", { name: "When to write a cover letter" })
        .closest("details"),
    ).toBeNull();
  });

  it("hides letter style when letters are off", () => {
    renderSection(vi.fn(() => Promise.resolve(true)));

    expect(screen.getByTestId("settings-ai-cover-letter-style")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Never/ }));
    expect(screen.queryByTestId("settings-ai-cover-letter-style")).toBeNull();
  });

  it("explains default background-check consent without contradicting Applying", () => {
    renderSection(vi.fn(() => Promise.resolve(true)));
    expect(
      screen
        .getByRole("switch", { name: "Background check" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      screen.getByText(
        "Ticks background or reference check consent on forms for you. Turn it off to be asked each time.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText(/never approves or sends an application on its own/),
    ).toBeNull();
  });

  it("says self-identification comes only from saved answers and is declined without one", () => {
    renderSection(vi.fn(() => Promise.resolve(true)));
    expect(
      screen.getByText(
        'Voluntary gender, ethnicity, veteran and disability questions, answered only from your saved answers. A "No" counts as your answer too. Without a saved answer, Nestor picks "Prefer not to say" when a question is required and leaves optional ones blank.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/answered from your profile/u)).toBeNull();
  });

  it("shows default per-employer pacing limit (3), edits on blur, and toggles Unlimited (null)", async () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    renderSection(onUpdateAiBehavior);

    const input = screen.getByLabelText<HTMLInputElement>(
      /Max applications per employer \(7 days\)/i,
    );
    expect(input.value).toBe("3");

    fireEvent.change(input, { target: { value: "5" } });
    expect(onUpdateAiBehavior).not.toHaveBeenCalled();
    fireEvent.blur(input);

    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(1));
    expect(
      onUpdateAiBehavior.mock.calls[0]?.[0].aiBehavior?.applying,
    ).toMatchObject({
      maxApplicationsPerEmployerPerWeek: 5,
    });

    fireEvent.click(screen.getByRole("button", { name: "Unlimited" }));
    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(2));
    expect(
      onUpdateAiBehavior.mock.calls[1]?.[0].aiBehavior?.applying,
    ).toMatchObject({
      maxApplicationsPerEmployerPerWeek: null,
    });
    expect(input.value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Use default (3)" }));
    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(3));
    expect(
      onUpdateAiBehavior.mock.calls[2]?.[0].aiBehavior?.applying,
    ).toMatchObject({
      maxApplicationsPerEmployerPerWeek: 3,
    });
    expect(input.value).toBe("3");
  });

  it("surfaces clear validation feedback for invalid weekly employer limits instead of silently ignoring or saving partial prefixes", () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    const view = renderSection(onUpdateAiBehavior);

    const input = screen.getByLabelText<HTMLInputElement>(
      /Max applications per employer \(7 days\)/i,
    );

    // 0, negatives, decimals, non-numeric, and >100 stay visible with a clear alert.
    for (const invalid of ["0", "-2", "3.5", "12abc", "101"]) {
      fireEvent.change(input, { target: { value: invalid } });
      expect(input.value).toBe(invalid);
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(
        screen.getByTestId("settings-employer-pacing-error").textContent,
      ).toMatch(/whole number between 1 and 100/i);
      fireEvent.blur(input);
      expect(onUpdateAiBehavior).not.toHaveBeenCalled();
    }

    // Typing a valid prefix ("15") and continuing to an invalid value ("150")
    // cancels the pending autosave so "15" is never silently committed.
    fireEvent.change(input, { target: { value: "15" } });
    expect(screen.queryByTestId("settings-employer-pacing-error")).toBeNull();
    fireEvent.change(input, { target: { value: "150" } });
    expect(input.value).toBe("150");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.blur(input);
    expect(onUpdateAiBehavior).not.toHaveBeenCalled();

    // Unmounting while invalid never flushes the stale "15" prefix either.
    view.unmount();
    expect(onUpdateAiBehavior).not.toHaveBeenCalled();
  });

  it("recovers cleanly from an invalid weekly employer limit on later valid edits or Unlimited", async () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    renderSection(onUpdateAiBehavior);

    const input = screen.getByLabelText<HTMLInputElement>(
      /Max applications per employer \(7 days\)/i,
    );

    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getByTestId("settings-employer-pacing-error")).toBeTruthy();

    fireEvent.change(input, { target: { value: "07" } });
    expect(screen.queryByTestId("settings-employer-pacing-error")).toBeNull();
    expect(input.getAttribute("aria-invalid")).toBe("false");
    fireEvent.blur(input);

    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(1));
    expect(input.value).toBe("7");
    expect(
      onUpdateAiBehavior.mock.calls[0]?.[0].aiBehavior?.applying,
    ).toMatchObject({
      maxApplicationsPerEmployerPerWeek: 7,
    });

    // Invalid entry followed by clicking Unlimited clears the error and saves null.
    fireEvent.change(input, { target: { value: "999" } });
    expect(screen.getByTestId("settings-employer-pacing-error")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unlimited" }));

    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("settings-employer-pacing-error")).toBeNull();
    expect(input.value).toBe("");
    expect(
      onUpdateAiBehavior.mock.calls[1]?.[0].aiBehavior?.applying,
    ).toMatchObject({
      maxApplicationsPerEmployerPerWeek: null,
    });
  });

  it("explains that marketing contact covers future role storage and respects saved answers", () => {
    renderSection(vi.fn().mockResolvedValue(true));
    fireEvent.click(screen.getByText(/Declarations it may tick for you/));
    expect(screen.getByText("Marketing contact")).toBeTruthy();
    expect(
      screen.getByText(/keep your data for that purpose, including for a stated period.*saved answer for matching terms takes priority/),
    ).toBeTruthy();
  });

  it("defaults Let Nestor represent me to off without discarding saved declarations, supports affirmative opt-in, and saves selected-job eligibility conflict choice", async () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    renderSection(onUpdateAiBehavior);

    const representSwitch = screen.getByRole("switch", {
      name: "Let Nestor represent me",
    });
    expect(representSwitch.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/automatically resume waiting applications and send them/i)).toBeTruthy();
    expect(screen.getByText(/Existing requests stay in Needs you until you decide/)).toBeTruthy();
    expect(
      screen.getByText(/Declarations it may tick for you: 4 of 6 allowed/i),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /^Ask for each job/ }).getAttribute("aria-checked"),
    ).toBe("true");
    // The choice says what a conflict is, what it covers, and that Needs
    // you's "Always apply" is the same setting.
    expect(
      screen.getByRole("radio", { name: /^Always apply.*true details/ }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /residence, work-permit or language requirement you\s+don’t meet.*Daily run picks don’t change.*“Always apply” in Needs you turns this on/s,
      ),
    ).toBeTruthy();

    fireEvent.click(representSwitch);
    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(1));
    expect(
      onUpdateAiBehavior.mock.calls[0]?.[0].aiBehavior?.applying,
    ).toMatchObject({
      representMe: true,
      preApprovedDeclarations: [
        "truthfulness_certification",
        "privacy_notice_acknowledgement",
        "terms_acceptance",
        "background_check_consent",
      ],
    });

    fireEvent.click(screen.getByRole("radio", { name: /^Always apply/ }));
    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(2));
    expect(
      onUpdateAiBehavior.mock.calls[1]?.[0].aiBehavior?.applying,
    ).toMatchObject({
      eligibilityConflictBehavior: "always_apply",
    });
  });

  it("offers complete CV history as an opt-in that is off until the person turns it on", async () => {
    const onUpdateAiBehavior = vi
      .fn<(input: UpdateAiBehaviorInput) => Promise<boolean>>()
      .mockResolvedValue(true);
    renderSection(onUpdateAiBehavior);
    const cvSwitch = screen.getByRole("switch", {
      name: "My CV history is complete — answer No for unlisted employers",
    });
    expect(cvSwitch.getAttribute("aria-checked")).toBe("false");
    expect(
      screen.getByText(/Past applications, interviews and referrals are still asked separately/),
    ).toBeTruthy();

    fireEvent.click(cvSwitch);
    await waitFor(() => expect(onUpdateAiBehavior).toHaveBeenCalledTimes(1));
    expect(
      onUpdateAiBehavior.mock.calls[0]?.[0].aiBehavior?.applying,
    ).toMatchObject({ workHistoryComplete: true, representMe: false });
  });
});
