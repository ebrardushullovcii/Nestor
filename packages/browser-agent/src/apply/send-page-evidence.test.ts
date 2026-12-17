import { describe, expect, test } from "vitest";
import {
  safePageUrl,
  sendEvidenceKey,
  sendEvidencePage,
} from "./send-page-evidence";
import type { ApplyFormObservation } from "./types";

function observation(
  overrides: Partial<ApplyFormObservation> = {},
): ApplyFormObservation {
  return {
    observedAt: "2026-12-17T10:00:00.000Z",
    url: "https://jobs.employer.test/acme/role-1/apply?token=secret#step",
    title: "Application received",
    headings: [{ level: 1, text: "Application" }],
    bodyTextExcerpt: "Short excerpt",
    bodyTextForQuestions: "Short excerpt",
    controls: [],
    actions: [],
    links: [],
    clickables: [],
    validationErrors: [],
    signature: "sig-1",
    ...overrides,
  } as ApplyFormObservation;
}

describe("sendEvidencePage", () => {
  test("keeps confirmation and error copy past 8,000 characters without silent truncation", () => {
    const longLead = "Job description filler. ".repeat(450);
    expect(longLead.length).toBeGreaterThan(10_000);
    const confirmation =
      "Thank you! Your application #982341 for Senior Engineer was received.";
    const fullText = `${longLead}\n\n\n\n${confirmation}`;

    const page = sendEvidencePage(
      observation({
        bodyTextForQuestions: fullText,
        bodyTextExcerpt: fullText.slice(0, 500),
      }),
      "same",
    );

    expect(page.pageText).toContain(confirmation);
    expect(page.pageText!.length).toBeGreaterThan(10_000);
    expect(page.pageUrl).toBe("https://jobs.employer.test/acme/role-1/apply");
    expect(page.otherTab).toBeUndefined();
  });

  test("records otherTab, validationErrors, title, and strips query/fragment", () => {
    expect(safePageUrl("https://a.test/x?secret=1#hash")).toBe(
      "https://a.test/x",
    );
    expect(safePageUrl(null)).toBeNull();

    const page = sendEvidencePage(
      observation({
        title: "Verification",
        bodyTextForQuestions: "Check required fields.",
        validationErrors: ["Phone number is required"],
      }),
      "other",
    );

    expect(page).toMatchObject({
      observedAt: "2026-12-17T10:00:00.000Z",
      pageUrl: "https://jobs.employer.test/acme/role-1/apply",
      title: "Verification",
      pageText: "Check required fields.",
      validationErrors: ["Phone number is required"],
      otherTab: true,
    });
  });

  test("sendEvidenceKey detects late-page confirmation changes beyond 8,000 chars", () => {
    const prefix = "a".repeat(9_000);
    const pending = {
      tool: "observe" as const,
      requests: [],
      headings: [],
      sendControlPresent: false,
      ...sendEvidencePage(
        observation({ bodyTextForQuestions: `${prefix}\nSubmitting...` }),
        "same",
      ),
    };
    const confirmed = {
      tool: "observe" as const,
      requests: [],
      headings: [],
      sendControlPresent: false,
      ...sendEvidencePage(
        observation({
          bodyTextForQuestions: `${prefix}\nApplication received.`,
        }),
        "same",
      ),
    };
    expect(sendEvidenceKey(pending)).not.toBe(sendEvidenceKey(confirmed));
  });
});
