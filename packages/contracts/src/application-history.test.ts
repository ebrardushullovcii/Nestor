import { expect, test } from "vitest";
import { ApplicationAttemptProgressSchema } from "./application-history";

const progress = {
  pageUrl: "https://employer.example.test/form",
  step: { label: null, index: null, total: null },
  filledFields: ["Name"],
  uploadedFiles: [],
};

test("reads earlier progress and round-trips filled values and post-press facts", () => {
  expect(ApplicationAttemptProgressSchema.parse(progress)).toEqual(progress);
  const updated = {
    ...progress,
    filledValues: [{ field: "Name", value: "Sam Sample" }],
    investigations: [{ channel: "mailbox", result: "no_receipt_observed" }],
    sends: [
      {
        sendCallId: "send-1",
        eligibilityInstruction: "always_apply",
        observation: {
          pageUrl: progress.pageUrl,
          step: progress.step,
          headings: ["Application"],
          answeredFields: ["Name"],
          missingRequiredFields: [],
          invalidFields: [],
        },
        review: {
          siteLabel: "Employer",
          pageUrl: progress.pageUrl,
          answers: [],
          attachments: [],
          intermediateSaved: false,
          waitingOnYou: [],
          letter: null,
          preparedAt: "2026-11-30T12:00:00.000Z",
        },
        afterPress: [
          {
            tool: "click",
            requests: [
              {
                method: "POST",
                host: "employer.example.test",
                path: "/candidates",
                status: 429,
                responseText: "This submission cannot be accepted.",
                failure: null,
                finalSubmit: false,
              },
            ],
            headings: ["Please contact recruiting"],
            sendControlPresent: true,
          },
          {
            tool: "observe",
            requests: [],
            headings: ["Thank you for applying"],
            sendControlPresent: null,
            observedAt: "2026-11-30T12:01:00.000Z",
            pageUrl: "https://employer.example.test/confirmation",
            title: "Application received",
            pageText: "Thank you for applying. We received your application.",
            validationErrors: [],
            otherTab: true,
          },
        ],
      },
    ],
  };
  expect(ApplicationAttemptProgressSchema.parse(updated)).toEqual(updated);
});

test("investigation records do not accept mailbox URLs, queries, or message content", () => {
  expect(
    ApplicationAttemptProgressSchema.safeParse({
      ...progress,
      investigations: [
        {
          channel: "mailbox",
          result: "receipt_observed",
          url: "https://mail.example.test/search?query=private",
          subject: "Private message",
        },
      ],
    }).success,
  ).toBe(false);
});
