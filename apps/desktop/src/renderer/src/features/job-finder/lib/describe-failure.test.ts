import { RESUME_IMPORT_AI_UNAVAILABLE } from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import {
  NO_PROGRESS_MESSAGE,
  plainRecordedJobFinderText,
  splitBlockedAttemptNote,
  describeFailure,
} from "./describe-failure";

describe("recorded Job Finder copy", () => {
  it("explains how to resume an import when the writing model is unavailable", () => {
    const failure = describeFailure(
      new Error(`Error invoking remote method 'profile:import': Error: ${RESUME_IMPORT_AI_UNAVAILABLE}`),
      { action: "import your resume" },
    );
    expect(failure.kind).toBe("resume_import_ai_unavailable");
    expect(failure.userMessage).toContain("resume and profile are unchanged");
    expect(failure.userMessage).toMatch(/Settings > AI.*manually/);
    expect(failure.userMessage).not.toContain("remote method");
  });

  const internal =
    "The page did not expose a new form state after the previous safe advance. The runtime stopped instead of repeating a control or guessing at page behavior.";

  it("never exposes internal no-progress language", () => {
    expect(plainRecordedJobFinderText(internal)).toBe(NO_PROGRESS_MESSAGE);
    expect(
      splitBlockedAttemptNote(`${internal} Blocked: xhr POST /apply`),
    ).toEqual({
      message: NO_PROGRESS_MESSAGE,
      technicalDetails: "Blocked: xhr POST /apply",
    });
    expect(plainRecordedJobFinderText(internal)).not.toMatch(
      /safe advance|form state|runtime/iu,
    );
  });
});

describe("paused background work", () => {
  it("turns the activity-paused IPC error into a resume instruction", () => {
    const description = describeFailure(
      new Error(
        "Error invoking remote method 'job-finder:start-apply-copilot-run': Error: All work is paused, so this did not start. Press Continue on Home to start work again.",
      ),
      { action: "start this application" },
    );
    expect(description.kind).toBe("paused");
    expect(description.userMessage).toBe(
      "Could not start this application. All work is paused, so nothing new can start. Press Continue on Home, then try again.",
    );
    expect(description.userMessage).not.toContain("remote method");
  });
});

it("keeps service listing advice without its Electron wrapper and hides arbitrary errors", async () => {
  const { describeListingReadFailure, describeBrowserJobFailure } =
    await import("./describe-failure");
  const advice =
    "The listing could not be read from this page. Open the listing and try again.";
  expect(
    describeListingReadFailure(
      new Error(
        `Error invoking remote method 'job-finder:assess': Error: ${advice}`,
      ),
    ),
  ).toBe(advice);
  expect(
    describeListingReadFailure(new Error("Model provider secret payload")),
  ).toBe("Could not assess this listing. Try again.");
  expect(
    describeBrowserJobFailure(
      new Error(
        "Job Finder could not read a job title and employer on this page. Open the job's own listing and try again.",
      ),
    ),
  ).toContain("could not read a job title and employer");
});

it("names a failed listing site and reserves the internet sentence for an offline device", async () => {
  const { describeListingReadFailure } = await import("./describe-failure");
  const failure = new Error("fetch failed");
  expect(
    describeListingReadFailure(failure, {
      listingUrl: "https://careers.example.test/jobs/one?private=value",
      online: true,
    }),
  ).toBe(
    "Job Finder could not reach careers.example.test. Open the listing in the browser and try again.",
  );
  expect(
    describeListingReadFailure(failure, {
      listingUrl: "https://careers.example.test/jobs/one",
      online: false,
    }),
  ).toContain("could not reach the internet");
  expect(describeListingReadFailure(failure, { online: true })).not.toContain(
    "internet",
  );
  expect(
    describeListingReadFailure(failure, {
      listingUrl: "https://[invalid-url",
      online: true,
    }),
  ).toBe(
    "Job Finder could not reach this job site. Open the listing in the browser and try again.",
  );
});

describe("a file that moved or was deleted", () => {
  it("says so in plain words and keeps the raw text behind details", () => {
    const failure = describeFailure(
      new Error(
        "Error invoking remote method 'job-finder:import-resume': Error: ENOENT: no such file or directory, open 'C:/Users/person/resume.pdf'",
      ),
      { action: "import your resume" },
    );
    expect(failure.kind).toBe("file_missing");
    expect(failure.userMessage).not.toMatch(/ENOENT|no such file/);
    expect(failure.technicalDetails).toContain("ENOENT");
  });
});

// W131 fresh install: reading a resume again while the AI account refused
// said "Something went wrong and this did not finish".
describe("the AI refusing or not answering", () => {
  it.each([
    "Error invoking remote method 'job-finder:profile-workflow': Error: The AI connection failed, so your resume could not be read. Your file is saved. Try again when the connection is back, or continue manually.",
    "Your AI account has run out of credit, so the AI could not do this and nothing was changed. Top it up from Needs you. Nestor picks this up again by itself once the AI answers.",
    "Nestor's AI service is paused, so nothing was changed. Your work continues by itself when it is back.",
  ])("points to Needs you instead of a generic failure: %s", (message) => {
    const description = describeFailure(new Error(message), {
      action: "read your resume again",
    });
    expect(description.kind).toBe("ai_refused");
    expect(description.userMessage).toBe(
      "Could not read your resume again. The AI did not answer, so nothing changed. If Needs you shows a step for your AI account, finish it there and this carries on by itself; otherwise try again in a few minutes.",
    );
  });
});

describe("damaged, incomplete, or empty resume files", () => {
  it.each([
    "Error invoking remote method 'job-finder:profile-workflow-import': Error: p19-cv-export-error.pdf could not be opened as a PDF; it looks damaged or incomplete. Your current resume is unchanged. Save or export it again, or import a DOCX or text copy.",
    "p19-messy-roles-truncated.pdf could not be opened as a PDF; it looks damaged or incomplete. Your current resume is unchanged. Save or export it again, or import a DOCX or text copy.",
    "broken.docx could not be opened as a DOCX; it looks damaged or incomplete. Your current resume is unchanged. Save or export it again, or import a PDF or text copy.",
    "empty.txt is empty and has no resume text to import. Your current resume is unchanged. Choose another file or paste your resume text.",
    "Drop a PDF, DOCX, TXT or Markdown file, or choose one instead.",
  ])("explains the unreadable file refusal instead of a generic error: %s", (message) => {
    const description = describeFailure(new Error(message), {
      action: "import your resume",
    });
    expect(description.kind).toBe("unreadable_resume_file");
    expect(description.userMessage).toMatch(/could not be opened|damaged|incomplete/i);
    expect(description.userMessage).toContain("Your current resume is unchanged.");
    expect(description.userMessage).not.toContain("remote method");
  });
});
