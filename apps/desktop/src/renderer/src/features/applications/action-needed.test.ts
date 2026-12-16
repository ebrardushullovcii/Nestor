import type { ApplicationDetails } from "@nestor/contracts";
import { describe, expect, it } from "vitest";

import {
  actionNeededText,
  actionSite,
  captchaFormUrl,
  doneSoFar,
  hostOf,
  sentStatus,
  taskAction,
} from "./action-needed";

const AT = "2026-11-03T19:34:00.000Z";

function record(
  patch: {
    state?: ApplicationDetails["application"]["state"];
    submittedAt?: string | null;
    reviewCard?: Partial<NonNullable<ApplicationDetails["reviewCard"]>> | null;
    receipt?: Partial<NonNullable<ApplicationDetails["receipt"]>> | null;
  } = {},
): ApplicationDetails {
  return {
    application: {
      id: 3,
      jobId: 3,
      mode: "confirm_before_submit",
      title: "Synthetic role",
      company: "Synthetic harbor-health",
      location: "Berlin, Germany",
      state: patch.state ?? "needs_you",
      attempt: 1,
      queuedAt: AT,
      updatedAt: AT,
      submittedAt: patch.submittedAt ?? null,
      error: null,
    },
    summary: null,
    detail: null,
    resumeFileName: "campaign-synthetic-jamie.txt",
    reviewCard:
      patch.reviewCard === null
        ? null
        : {
            siteLabel: "Synthetic harbor-health",
            pageUrl: null,
            answers: [
              {
                question: "Referral code",
                answer: "person-kept",
                source: "Profile",
                written: false,
                groundedIn: [],
              },
            ],
            attachments: [],
            intermediateSaved: false,
            letter: null,
            waitingOnYou: [],
            preparedAt: AT,
            ...patch.reviewCard,
          },
    receipt: (patch.receipt
      ? {
          outcome: "outcome_uncertain",
          attemptedAt: AT,
          verifiedAt: null,
          evidence: [],
          ...patch.receipt,
        }
      : null) as ApplicationDetails["receipt"],
  };
}

const question = {
  kind: "question" as const,
  prompt: "What is your notice period?",
  input: "text" as const,
  scope: { country: "", siteOrigin: "" },
};

describe("the ACTION NEEDED line", () => {
  it("names the site and the exact question a normal question asks", () => {
    const text = actionNeededText({
      site: actionSite(question, [{ company: "Employer 0" }]),
      action: taskAction(question),
      done: doneSoFar(record()),
      sent: sentStatus(record()),
    });
    expect(text).toMatch(
      /^ACTION NEEDED — Employer 0: Give your answer to “What is your notice period\?”\. Done so far: filled 1 field \(.+\)\. Sent: no application send recorded\./u,
    );
  });

  it("shows the employer and the decision instead of reading a whole eligibility prompt as a question", () => {
    const task = {
      ...question,
      prompt: "Requirement — saved facts — Apply anyway?",
      scope: { country: "UK", siteOrigin: "https://board.example.test" },
      askReason: {
        kind: "no_source" as const,
        detail: "The employer requires a permit.",
        eligibilityConflict: {
          kind: "work_authorization" as const,
          requirement: "A current work permit is required.",
          applicantFact: "I don’t have a work permit.",
        },
      },
    };
    expect(actionSite(task, [{ company: "Stow Charts" }])).toBe("Stow Charts");
    expect(taskAction(task, { onApplication: true })).toBe(
      "Decide whether to apply anyway in Needs you. A current work permit is required.",
    );
  });

  it("names the site host and the recorded step for a site sign-in, without its address", () => {
    const signIn = {
      kind: "sign_in" as const,
      prompt:
        "Sign in at https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&scope=drive to continue",
      input: "text" as const,
      scope: { country: "", siteOrigin: "https://accounts.google.com" },
    };
    const line = {
      site: actionSite(signIn, [{ company: "Synthetic harbor-health" }]),
      action: taskAction(signIn),
    };
    expect(line.site).toBe("accounts.google.com");
    expect(line.action).toBe(
      "Sign in at accounts.google.com to continue. Then press “Check again”.",
    );
    expect(line.action).not.toMatch(/client_id|scope=|oauth2|https?:/u);
    // On the application it points at the control's real place.
    expect(taskAction(signIn, { onApplication: true })).toMatch(
      /Then press “Check again” in Needs you\.$/u,
    );
  });

  it("shows the recorded extra-access reason when supplied, and never guesses one", () => {
    const google = {
      kind: "sign_in" as const,
      prompt: "Google needs you to finish this step.",
      input: "text" as const,
      scope: { country: "", siteOrigin: "https://accounts.google.com" },
    };
    expect(
      taskAction(google, {
        accessDetail:
          "Nestor cannot prove this request is limited to your name, email and profile picture. Review the Google access request yourself.",
      }),
    ).toBe(
      "Google needs you to finish this step. Nestor cannot prove this request is limited to your name, email and profile picture. Review the Google access request yourself. Then press “Check again”.",
    );
    // Without a recorded reason it says only what was recorded: no Drive,
    // no password, no sign-in that did not happen.
    const bare = taskAction(google);
    expect(bare).toBe(
      "Google needs you to finish this step. Then press “Check again”.",
    );
    expect(bare).not.toMatch(/drive|password|signed in/iu);
  });

  it("uses a crisp summary without repeating the prompt when promptInBody is true", () => {
    const longPrompt =
      "Complete the CAPTCHA verification on the Firstup application page in the browser. Once the challenge is solved and the form is accessible, return here and check again.";
    const captcha = {
      kind: "captcha" as const,
      prompt: longPrompt,
      input: "text" as const,
      scope: { country: "", siteOrigin: "https://job-boards.greenhouse.io" },
    };
    const action = taskAction(captcha, { promptInBody: true });
    expect(action).toBe(
      "Complete the CAPTCHA in the browser, then press “Check again”.",
    );
    expect(action).not.toContain(longPrompt);

    expect(
      taskAction(
        {
          kind: "sign_in",
          prompt: "Sign in to continue.",
          input: "text",
          scope: { country: "", siteOrigin: "https://accounts.google.com" },
        },
        {
          promptInBody: true,
          accessDetail:
            "Review the Google access request yourself before continuing.",
        },
      ),
    ).toBe(
      "Sign in on the site in the browser. Review the Google access request yourself before continuing. Then press “Check again”.",
    );

    expect(
      taskAction(
        {
          kind: "mfa",
          prompt: "Enter the 6-digit code sent to your phone.",
          input: "text",
          scope: { country: "", siteOrigin: "https://jobs.example.test" },
        },
        { promptInBody: true },
      ),
    ).toBe(
      "Enter the verification code in the browser, then press “Check again”.",
    );
  });

  it("names the form's own control for a step handed to the person", () => {
    expect(
      taskAction({
        ...question,
        prompt: 'Press "Save and continue" on the site, then continue',
      }),
    ).toBe(
      'Press "Save and continue" on the form yourself, then press “I pressed it, continue” here.',
    );
    expect(
      taskAction({ ...question, prompt: "Resume, Your CV — upload failed" }),
    ).toBe(
      "Attach the file for Resume, Your CV on the form; the upload failed.",
    );
  });

  it("says Nestor already pressed a step once when the page did not confirm it", () => {
    const detail =
      'Nestor pressed "Save and Continue" once on step 1 of 3, but the form did not show step 2 of 3 afterwards. It will not press it again. Check the form; if that step is not done, press "Save and Continue" yourself.';
    const prompt = 'Press "Save and Continue" on the site, then continue';
    expect(
      taskAction({
        ...question,
        prompt,
        askReason: {
          kind: "page_refused",
          check: "step_not_confirmed",
          detail,
        },
      }),
    ).toBe(`${detail} Then press “I pressed it, continue” here.`);
    expect(
      taskAction(
        {
          ...question,
          prompt,
          askReason: {
            kind: "page_refused",
            check: "step_not_confirmed",
            detail,
          },
        },
        { onApplication: true },
      ),
    ).toBe(`${detail} Then press “I pressed it, continue” in Needs you.`);
    // Another recorded reason on a step handover keeps the plain step line.
    expect(
      taskAction({
        ...question,
        prompt,
        askReason: {
          kind: "page_refused",
          check: "native_page_attachment",
          detail: "Nestor could not attach automation to that exact tab.",
        },
      }),
    ).toBe(
      'Press "Save and Continue" on the form yourself, then press “I pressed it, continue” here.',
    );
  });

  it("says a question Nestor could not read is Nestor's problem, not a personal question", () => {
    const action = taskAction({
      ...question,
      askReason: {
        kind: "no_source",
        check: "question_classification",
        detail: "provider timeout",
      },
    });
    expect(action).toMatch(/^Nestor could not read the question/u);
    expect(action).toContain(
      "This is a Nestor problem, not missing information",
    );
    expect(action).not.toContain("Give your answer");
    expect(action).not.toContain("answer it here");
    expect(action).toContain("Press “Open application”");
  });

  it("handles malformed URLs in hostOf, actionSite, and taskAction without throwing", () => {
    expect(hostOf("")).toBeNull();
    expect(hostOf("not a url")).toBeNull();
    expect(hostOf("https://[invalid")).toBeNull();
    expect(
      actionSite({ scope: { country: "", siteOrigin: "https://[invalid" } }, [
        { company: "Acme Replica" },
      ]),
    ).toBe("Acme Replica");
    expect(
      taskAction({
        kind: "sign_in",
        prompt: "Sign in at https://[invalid/path to continue",
        input: "text",
        scope: { country: "", siteOrigin: "https://[invalid" },
      }),
    ).toBe("Sign in at the site to continue. Then press “Check again”.");
  });
});

describe("done so far and sent", () => {
  const profileDetails = ["profile.fullName", "profile.email"].map((key) => ({
    fieldKey: key,
    sourceId: key,
    question: key === "profile.email" ? "Email" : "Full name",
    answer: key === "profile.email" ? "sample@example.test" : "Sam Sample",
    source: "your profile",
    written: false,
    groundedIn: [],
  }));

  it("keeps the browser handoff's copyable identity details out of form progress", () => {
    const details = record({
      reviewCard: {
        answers: profileDetails,
        attachmentReceipt: { mode: "no_file_input" },
      },
    });
    expect(doneSoFar(details)).toBe("nothing is recorded on the form yet.");
    expect(sentStatus(details)).toMatch(/^no application send recorded\./u);
    expect(details.reviewCard?.answers).toHaveLength(2);
  });

  it("counts real fields filled from the same profile sources alongside a copy-only row", () => {
    const details = record({
      reviewCard: {
        answers: [
          profileDetails[0]!,
          {
            ...profileDetails[1]!,
            fieldKey: "https://jobs.example.test/apply||field:text:0|Email",
          },
        ],
        attachments: [{ label: "Resume", fileName: "cv.pdf", field: "cv" }],
      },
    });
    expect(doneSoFar(details)).toMatch(/^filled 1 field, attached cv\.pdf \(/u);
  });

  it("lists only what the run recorded on the form", () => {
    expect(doneSoFar(record({ reviewCard: null }))).toBe(
      "nothing is recorded on the form yet.",
    );
    expect(
      doneSoFar(
        record({
          reviewCard: {
            attachments: [
              {
                label: "Resume",
                fileName: "cv.pdf",
                field: "resume",
              },
            ],
          },
        }),
      ),
    ).toMatch(/^filled 1 field, attached cv\.pdf \(/u);
    // The selected resume alone is not an attachment the form took.
    expect(doneSoFar(record())).not.toContain("campaign-synthetic-jamie.txt");
  });

  it("distinguishes a retained attachment from a fresh upload", () => {
    const details = record({
      reviewCard: {
        attachments: [
          { label: "Resume", field: "CV", fileName: "old.pdf", retained: true },
          { label: "Letter", field: "Letter", fileName: "letter.pdf" },
        ],
      },
    });
    expect(doneSoFar(details)).toContain(
      "attached letter.pdf, already on the form: old.pdf",
    );
  });

  it("describes the form that was sent when the resumed attempt only checked its status", () => {
    const details = {
      ...record({ state: "uncertain", reviewCard: { answers: [] } }),
      earlierSendForm: {
        filledFieldCount: 4,
        attachedFileNames: ["synthetic-resume.pdf"],
      },
    };
    expect(doneSoFar(details)).toBe(
      "the attempt that pressed Send filled 4 fields and had synthetic-resume.pdf on the form.",
    );
  });

  it("claims a send only from a recorded receipt, naming who recorded it from its structure", () => {
    const page = {
      id: "page",
      kind: "employer_site_state" as const,
      observedAt: AT,
      destination: { origin: "https://jobs.example.test", safePath: "/thanks" },
      artifactRefId: null,
      summary:
        "Your application is scheduled and will be sent in a few minutes.",
    };
    const sent = (
      receipt: Partial<NonNullable<ApplicationDetails["receipt"]>>,
    ) =>
      sentStatus(
        record({
          state: "submitted",
          submittedAt: AT,
          receipt: { outcome: "submitted", verifiedAt: AT, ...receipt },
        }),
      );
    expect(sent({ evidence: [] })).toMatch(/^yes, recorded /u);
    // An older page note with no recorded checker is recorded, not confirmed.
    expect(sent({ evidence: [page] })).toMatch(/^yes, recorded /u);
    expect(
      sent({
        evidence: [page],
        browserAction: { reason: "model_observed_outcome" },
      }),
    ).toMatch(/^yes, recorded by the AI /u);
    expect(
      sent({ evidence: [{ ...page, kind: "operator_confirmation" }] }),
    ).toMatch(/^yes, you confirmed /u);
    // A reopened record names the earlier record, which may never have
    // been a confirmation.
    const reopened = sentStatus(
      record({
        state: "uncertain",
        submittedAt: null,
        receipt: {
          outcome: "outcome_uncertain",
          verifiedAt: null,
          evidence: [{ ...page, kind: "operator_confirmation" }],
          browserAction: { reason: "reopened_for_check" },
        },
      }),
    );
    expect(reopened).toBe(
      "unconfirmed (reopened — the earlier record is in Send history).",
    );
    expect(reopened).not.toMatch(/confirmation/u);
    for (const status of [
      sent({ evidence: [page] }),
      sent({
        evidence: [page],
        browserAction: { reason: "model_observed_outcome" },
      }),
    ])
      expect(status).not.toMatch(
        /site confirmed|employer confirmed|verified/iu,
      );
  });

  it("keeps an uncertain send unknown, never sent or not sent", () => {
    expect(
      sentStatus(
        record({
          state: "uncertain",
          submittedAt: AT,
          receipt: { outcome: "outcome_uncertain" },
        }),
      ),
    ).toMatch(/^unknown\./u);
    const sent = sentStatus(
      record({ state: "uncertain", receipt: { outcome: "outcome_uncertain" } }),
    );
    expect(sent).toMatch(/^unknown\./u);
    expect(sentStatus(record({ state: "uncertain" }))).toBe(sent);
    expect(sent).not.toMatch(/pressed send/iu);
    expect(sent).not.toMatch(/^yes|not sent|nothing was sent|no application/iu);
  });

  it("does not turn a filled form or a missing receipt into zero writes", () => {
    const stopped = sentStatus(record({ state: "stopped" }));
    expect(stopped).toBe(
      "no application send recorded. Whether the site saved answers on its own is not verified.",
    );
    expect(stopped).not.toMatch(/nothing was sent|not sent\b/iu);
    expect(
      sentStatus(
        record({ state: "stopped", reviewCard: { intermediateSaved: true } }),
      ),
    ).toBe(
      "no application send recorded. The site saved some answers or files while Nestor filled the form.",
    );
    expect(
      sentStatus(
        record({ state: "stopped", receipt: { outcome: "not_submitted" } }),
      ),
    ).toBe("no, the application was not sent.");
  });

  it("resolves full employer form URLs for in-Nestor CAPTCHA cards with safe fallbacks", () => {
    const fullUrl =
      "https://careers.example.test/apply/9876/fullstack?source=board";
    expect(
      captchaFormUrl(
        {
          kind: "captcha",
          scope: { country: "", siteOrigin: "https://careers.example.test" },
          pageUrl: `${fullUrl}#section`,
        },
        null,
      ),
    ).toBe(fullUrl);

    // Pre-fix CAPTCHA rows with pageUrl=null fall back to same-origin reviewCard.pageUrl,
    // stripping secret/challenge query params while preserving ordinary job params.
    expect(
      captchaFormUrl(
        {
          kind: "captcha",
          scope: { country: "", siteOrigin: "https://careers.example.test" },
          pageUrl: null,
        },
        record({
          reviewCard: {
            pageUrl:
              "https://careers.example.test/apply/9876/fullstack?source=board&token=secret123&__cf_chl_tk=abc&code=999999#section",
          },
        }),
      ),
    ).toBe(fullUrl);

    // Cross-origin reviewCard URLs (e.g. origin job board) do not override the CAPTCHA host.
    expect(
      captchaFormUrl(
        {
          kind: "captcha",
          scope: { country: "", siteOrigin: "https://careers.example.test" },
          pageUrl: null,
        },
        record({
          reviewCard: { pageUrl: "https://job-board.example.test/jobs/42" },
        }),
      ),
    ).toBe("https://careers.example.test");

    // Non-CAPTCHA cards return null.
    expect(
      captchaFormUrl(
        {
          kind: "sign_in",
          scope: { country: "", siteOrigin: "https://careers.example.test" },
          pageUrl: fullUrl,
        },
        record({ reviewCard: { pageUrl: fullUrl } }),
      ),
    ).toBeNull();

    // actionSite falls back to pageUrl host when siteOrigin is blank.
    expect(
      actionSite(
        {
          scope: { country: "", siteOrigin: "" },
          pageUrl: fullUrl,
        },
        [{ company: "Fallback Co" }],
      ),
    ).toBe("careers.example.test");
  });
});
