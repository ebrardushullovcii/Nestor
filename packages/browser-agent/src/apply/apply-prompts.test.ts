import { describe, expect, it } from "vitest";

import { createApplySystemPrompt } from "./apply-prompts";
import type { ApplyAgentConfig } from "./types";

function promptConfig(
  mode: ApplyAgentConfig["authority"]["mode"] = "autonomous_submit",
): ApplyAgentConfig {
  return {
    hands: {} as ApplyAgentConfig["hands"],
    authority: {
      mode,
      submitAuthorized: mode === "autonomous_submit",
      preApprovedAttestationKinds: [
        "truthfulness_certification",
        "privacy_notice_acknowledgement",
        "terms_acceptance",
      ],
      salaryDisclosure: "answer_from_profile",
      allowedOrigins: ["https://jobs.replica.test"],
    },
    sources: {} as ApplyAgentConfig["sources"],
    application: {
      jobId: "job-1",
      applicationId: "app-1",
      startingUrl: "https://jobs.replica.test/apply/1",
    },
    siteLabel: "Replica ATS",
  };
}

describe("createApplySystemPrompt", () => {
  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "tells the model to verify auto-parsed dates and clear bogus end dates on current roles (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "Verify auto-parsed work-history and education dates against the applicant's Profile",
      );
      expect(prompt).toContain(
        "clear bogus end dates (such as today's date) on ongoing or current roles",
      );
      expect(prompt).toContain(
        'select "Currently work here" or "Present" when offered',
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "clarifies that generic travel or relocation willingness does not establish a recurring office cadence (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "generic travel or relocation willingness does not establish a recurring weekly or monthly in-office attendance cadence in another city or country unless explicitly recorded in the Profile or saved answers",
      );
      expect(prompt).toContain(
        "If a required compound question includes a travel or schedule commitment",
      );
    },
  );

  it.each(["autonomous_submit", "confirm_before_submit"] as const)(
    "hands off promptly after repeated upload refusals and keeps own_browser Answer sheet guidance honest (%s)",
    (mode) => {
      const prompt = createApplySystemPrompt(promptConfig(mode));
      expect(prompt).toContain(
        "clears or rejects the selected resume again after a second real attempt without progress",
      );
      expect(prompt).toContain(
        "Hand off promptly instead of repeating identical uploads",
      );
      expect(prompt).toContain(
        "use the card’s copyable Answer sheet and selected resume file path only when you have actually filled answers or a letter on the form",
      );
      expect(prompt).toContain(
        "use the card’s copyable Answer sheet and resume file path only when you have actually filled answers or a letter on the form",
      );
      expect(prompt).toContain(
        "if blocked before filling fields (such as on an initial CV upload step), point them to the selected resume file path and say the form fields still need to be filled in their browser",
      );
    },
  );
});
