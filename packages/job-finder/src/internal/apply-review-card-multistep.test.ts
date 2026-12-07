import { ApplicationReviewCardSchema } from "@nestor/contracts";
import { expect, test } from "vitest";
import { filterInvalidatedReviewAttachments } from "../applications/verified-upload-receipts";
import {
  mergeApplyReviewCards,
  scopeReviewCardToSameOrigin,
} from "./agent-application-preparation";

const address = "https://example.test/application";
const fieldKey = (step: number, question: string, url = address) =>
  `${url}|Screen ${step}|field:text:0|${question}`;

function completeCard() {
  const answers = Array.from({ length: 6 }, (_, index) => ({
    fieldKey: fieldKey(index + 1, `Question ${index + 1}`),
    question: `Question ${index + 1}`,
    answer: `Answer ${index + 1}`,
    source: index === 4 ? "your answer to this question" : "your profile",
    sourceId: index === 4 ? "applicationAnswer.verified" : "profile.fact",
    written: false,
  }));
  return ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic form",
    pageUrl: address,
    preparedAt: "2026-10-06T10:00:00.000Z",
    answers,
    observedFieldKeys: answers.map((answer) => answer.fieldKey),
    attachments: [
      {
        fieldKey: fieldKey(2, "Resume"),
        field: "Resume",
        label: "Your resume",
        fileName: "synthetic.pdf",
      },
    ],
  });
}

function observedCard(steps: number[]) {
  const previous = completeCard();
  const answers = previous.answers
    .filter((_, index) => steps.includes(index + 1))
    .map((answer) => ({
      ...answer,
      source: "the filled application form",
      sourceId: "observed.current",
    }));
  return ApplicationReviewCardSchema.parse({
    ...previous,
    answers,
    attachments: [],
    observedFieldKeys: answers.map((answer) => answer.fieldKey),
  });
}

test("repeated preparations on the last step retain every earlier answer and source", () => {
  const original = completeCard();
  let previous = original;
  for (let run = 0; run < 4; run += 1) {
    previous = mergeApplyReviewCards(previous, observedCard([6]), {
      freshPreparation: true,
    })!;
    expect(previous.answers).toEqual(original.answers);
    expect(previous.attachments).toEqual(original.attachments);
  }
});

test.each([
  { retained: true, legacyKey: undefined },
  { retained: false, legacyKey: undefined },
  { retained: true, legacyKey: "c4" },
  { retained: false, legacyKey: "c4" },
])(
  "merges a retained-page review after checking its previous upload ($retained, $legacyKey)",
  ({ retained, legacyKey }) => {
    const previous = completeCard();
    const attachment = { ...previous.attachments[0]!, fieldKey: legacyKey };
    const observedKey = `${address}|Screen 2|field:file:0|Resume`;
    previous.attachments = [attachment];
    const current = observedCard([2]);
    current.observedFieldKeys?.push(observedKey);
    current.attachments = retained
      ? [{ ...attachment, fieldKey: observedKey }]
      : [];
    expect(mergeApplyReviewCards(previous, current)?.attachments).toEqual(
      current.attachments,
    );
  },
);

test("restarting at the first step and stopping at the second drops later answers", () => {
  const previous = mergeApplyReviewCards(completeCard(), observedCard([6]), {
    freshPreparation: true,
  })!;
  const restarted = mergeApplyReviewCards(previous, observedCard([1, 2]), {
    freshPreparation: true,
  })!;
  expect(restarted.answers.map((answer) => answer.question)).toEqual([
    "Question 1",
    "Question 2",
  ]);
  expect(restarted.attachments).toEqual([]);
});

test("a removed field on an observed step disappears while other steps remain", () => {
  const previous = completeCard();
  previous.answers.push({
    ...previous.answers[5]!,
    question: "Removed question",
    fieldKey: fieldKey(6, "Removed question"),
  });
  previous.attachments.push({
    fieldKey: fieldKey(6, "Removed upload"),
    field: "Removed upload",
    label: "Portfolio",
    fileName: "removed.pdf",
  });
  const current = observedCard([6]);
  current.answers[0]!.answer = "Changed answer";
  const merged = mergeApplyReviewCards(previous, current, {
    freshPreparation: true,
  })!;
  expect(merged.answers).toHaveLength(6);
  expect(merged.answers[5]).toMatchObject({
    answer: "Changed answer",
    source: "the filled application form",
  });
  expect(merged.attachments).toEqual(completeCard().attachments);
});

test.each(["different address", "different step", "different fields"])(
  "a changed form drops the prior answers (%s)",
  (change) => {
    const current = observedCard([6]);
    const answer = current.answers[0]!;
    answer.fieldKey =
      change === "different address"
        ? fieldKey(6, answer.question, "https://example.test/replacement")
        : change === "different step"
          ? fieldKey(7, answer.question)
          : fieldKey(6, "Replacement question");
    if (change === "different fields") answer.question = "Replacement question";
    current.observedFieldKeys = [answer.fieldKey];
    const merged = mergeApplyReviewCards(completeCard(), current, {
      freshPreparation: true,
    })!;
    expect(merged.answers).toEqual(current.answers);
    expect(merged.attachments).toEqual([]);
  },
);

test("loading the form's start before reaching its last step counts as a restart", () => {
  const current = observedCard([1, 6]);
  expect(
    mergeApplyReviewCards(completeCard(), current, {
      freshPreparation: true,
    })!.answers.map((answer) => answer.question),
  ).toEqual(["Question 1", "Question 6"]);
});

test("a continuation does not revive fields removed from its observed step", () => {
  const previous = completeCard();
  previous.answers.push({
    ...previous.answers[5]!,
    question: "Removed question",
    fieldKey: fieldKey(6, "Removed question"),
  });
  expect(
    mergeApplyReviewCards(previous, observedCard([6]))!.answers,
  ).toHaveLength(6);
});

test("a later run may continue a step reached by a previous continuation", () => {
  const previous = completeCard();
  const current = observedCard([6]);
  current.answers[0]!.fieldKey = fieldKey(3, current.answers[0]!.question);
  current.observedFieldKeys = [current.answers[0]!.fieldKey];
  const partial = ApplicationReviewCardSchema.parse({
    ...previous,
    answers: previous.answers.slice(0, 2),
    observedFieldKeys: previous.observedFieldKeys!.slice(0, 2),
  });
  const continued = mergeApplyReviewCards(partial, current)!;
  const rerun = mergeApplyReviewCards(continued, current, {
    freshPreparation: true,
  })!;
  expect(rerun.answers).toEqual(continued.answers);
});

test("legacy cards with only the last run's observations retain their earlier steps", () => {
  const previous = completeCard();
  previous.observedFieldKeys = observedCard([6]).observedFieldKeys;
  expect(
    mergeApplyReviewCards(previous, observedCard([6]), {
      freshPreparation: true,
    })!.answers,
  ).toEqual(previous.answers);
});

test("a new recorded source replaces the previous source even when the value is unchanged", () => {
  const current = observedCard([6]);
  current.answers[0]!.source = "your Settings (on by default)";
  current.answers[0]!.sourceId = "settings.declaration";
  const merged = mergeApplyReviewCards(completeCard(), current, {
    freshPreparation: true,
  })!;
  expect(merged.answers).toHaveLength(6);
  expect(merged.answers[5]).toEqual(current.answers[0]);
});

test("revisiting the first screen does not change the recorded form start", () => {
  const continued = mergeApplyReviewCards(completeCard(), observedCard([1]))!;
  expect(continued.observedFieldKeys?.[0]).toBe(fieldKey(1, "Question 1"));
  expect(
    mergeApplyReviewCards(continued, observedCard([1, 2]), {
      freshPreparation: true,
    })!.answers,
  ).toHaveLength(2);
});

test("without observed-step evidence a fresh preparation drops unseen answers", () => {
  const current = observedCard([6]);
  delete current.observedFieldKeys;
  expect(
    mergeApplyReviewCards(completeCard(), current, {
      freshPreparation: true,
    })!.answers,
  ).toHaveLength(1);
});

test("a run that returns to earlier screens does not carry unobserved later answers", () => {
  const current = observedCard([6, 2]);
  current.observedFieldKeys = [
    fieldKey(6, "Question 6"),
    fieldKey(2, "Question 2"),
  ];
  expect(
    mergeApplyReviewCards(completeCard(), current, {
      freshPreparation: true,
    })!.answers.map((answer) => answer.question),
  ).toEqual(["Question 2", "Question 6"]);
});

test("scopeReviewCardToSameOrigin keeps same-origin earlier steps and drops cross-origin aggregator fields", () => {
  const step1Url = "https://ats.example.test/company/pub-1";
  const step2Url = "https://ats.example.test/company/pub-1/screening";
  const previous = ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic ATS",
    pageUrl: step1Url,
    preparedAt: "2026-12-07T10:00:00.000Z",
    answers: [
      {
        fieldKey: "https://board.other.test/jobs/1||field:text:0|Board filter",
        question: "Board filter",
        answer: "Remote",
        source: "shown on the form",
        sourceId: "observed.c0",
        written: false,
      },
      {
        fieldKey: `${step1Url}||field:text:0|Email`,
        question: "Email",
        answer: "alex@example.test",
        source: "your profile",
        sourceId: "profile.email",
        written: false,
      },
    ],
    observedFieldKeys: [
      "https://board.other.test/jobs/1||field:text:0|Board filter",
      `${step1Url}||field:text:0|Email`,
    ],
    attachments: [
      {
        fieldKey: `${step1Url}||field:file:0|Resume`,
        field: "Resume",
        label: "Tailored resume",
        fileName: "resume.pdf",
      },
    ],
  });
  const current = ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic ATS",
    pageUrl: step2Url,
    preparedAt: "2026-12-07T10:02:00.000Z",
    answers: [
      {
        fieldKey: `${step2Url}||field:text:0|Availability`,
        question: "Availability",
        answer: "Immediate",
        source: "your answer",
        sourceId: "answer.1",
        written: false,
      },
    ],
    observedFieldKeys: [`${step2Url}||field:text:0|Availability`],
    attachments: [],
  });

  const merged = mergeApplyReviewCards(
    scopeReviewCardToSameOrigin(previous, current),
    current,
  )!;
  expect(merged.answers.map(({ question, answer }) => [question, answer])).toEqual([
    ["Email", "alex@example.test"],
    ["Availability", "Immediate"],
  ]);
  expect(merged.attachments.map(({ fileName }) => fileName)).toEqual([
    "resume.pdf",
  ]);

  const redirectedConfirmation = ApplicationReviewCardSchema.parse({
    ...current,
    pageUrl: "https://employer.example.test/careers/thank-you",
  });
  const mergedAfterRedirect = mergeApplyReviewCards(
    scopeReviewCardToSameOrigin(previous, redirectedConfirmation),
    redirectedConfirmation,
  )!;
  expect(
    mergedAfterRedirect.answers.map(({ question, answer }) => [
      question,
      answer,
    ]),
  ).toEqual([
    ["Email", "alex@example.test"],
    ["Availability", "Immediate"],
  ]);
});

test("resumed unlabelled same-URL SPA form retains Step 1 answers and uploads while updating Step 2", () => {
  const spaUrl = "https://ats.example.test/apply/senior-engineer";
  const previous = ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic SPA",
    pageUrl: spaUrl,
    preparedAt: "2026-12-07T10:00:00.000Z",
    answers: [
      {
        fieldKey: `${spaUrl}||field:text:0|Email`,
        question: "Email",
        answer: "alex@example.test",
        source: "your profile",
        sourceId: "profile.email",
        written: false,
      },
      {
        fieldKey: `${spaUrl}||field:text:0|Availability`,
        question: "Availability",
        answer: "1 month",
        source: "your answer",
        sourceId: "answer.old",
        written: false,
      },
      {
        fieldKey: `${spaUrl}||field:text:0|Notes`,
        question: "Notes",
        answer: "Will clear on Step 2",
        source: "this application",
        sourceId: "chosen.notes",
        written: true,
      },
    ],
    observedFieldKeys: [
      `${spaUrl}||field:text:0|Email`,
      `${spaUrl}||field:file:0|Resume`,
      `${spaUrl}||field:text:0|Availability`,
      `${spaUrl}||field:text:0|Notes`,
    ],
    attachments: [
      {
        fieldKey: `${spaUrl}||field:file:0|Resume`,
        field: "Resume",
        label: "Tailored resume",
        fileName: "resume.pdf",
      },
    ],
  });
  const current = ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic SPA",
    pageUrl: spaUrl,
    preparedAt: "2026-12-07T10:05:00.000Z",
    answers: [
      {
        fieldKey: `${spaUrl}||field:text:0|Availability`,
        question: "Availability",
        answer: "2 weeks",
        source: "your answer",
        sourceId: "answer.new",
        written: false,
      },
    ],
    observedFieldKeys: [
      `${spaUrl}||field:text:0|Availability`,
      `${spaUrl}||field:text:0|Notes`,
    ],
    attachments: [],
  });

  const merged = mergeApplyReviewCards(
    scopeReviewCardToSameOrigin(previous, current),
    current,
  )!;
  expect(merged.answers.map(({ question, answer }) => [question, answer])).toEqual([
    ["Email", "alex@example.test"],
    ["Availability", "2 weeks"],
  ]);
  expect(merged.attachments.map(({ fileName }) => fileName)).toEqual([
    "resume.pdf",
  ]);
});

test("removing or invalidating a cover letter upload clears letter text from the merged receipt", () => {
  const step1Url = "https://ats.example.test/apply/step1";
  const step2Url = "https://ats.example.test/apply/step2";
  const previous = ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic ATS",
    pageUrl: step1Url,
    preparedAt: "2026-12-07T10:00:00.000Z",
    answers: [
      {
        fieldKey: `${step1Url}||field:text:0|Email`,
        question: "Email",
        answer: "alex@example.test",
        source: "your profile",
        sourceId: "profile.email",
        written: false,
      },
    ],
    observedFieldKeys: [
      `${step1Url}||field:text:0|Email`,
      `${step1Url}||field:file:0|Cover letter`,
    ],
    attachments: [
      {
        fieldKey: `${step1Url}||field:file:0|Cover letter`,
        field: "Cover letter",
        label: "Cover letter",
        fileName: "cover-letter.pdf",
      },
    ],
    letter: {
      text: "Dear Hiring Team, synthetic letter body.",
      fields: ["Cover letter"],
      groundedIn: ["your profile"],
    },
  });

  // Case 1: Cover letter file field was re-observed empty on the current screen.
  const currentObservedEmpty = ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic ATS",
    pageUrl: step1Url,
    preparedAt: "2026-12-07T10:03:00.000Z",
    answers: previous.answers,
    observedFieldKeys: [`${step1Url}||field:file:0|Cover letter`],
    attachments: [],
  });
  const mergedObservedEmpty = mergeApplyReviewCards(
    scopeReviewCardToSameOrigin(previous, currentObservedEmpty),
    currentObservedEmpty,
  )!;
  expect(mergedObservedEmpty.attachments).toEqual([]);
  expect(mergedObservedEmpty.letter).toBeNull();

  // Case 2: Cover letter file was invalidated on an off-screen step before Step 2 submit.
  const currentStep2 = ApplicationReviewCardSchema.parse({
    siteLabel: "Synthetic ATS",
    pageUrl: step2Url,
    preparedAt: "2026-12-07T10:04:00.000Z",
    answers: [
      {
        fieldKey: `${step2Url}||field:text:0|Availability`,
        question: "Availability",
        answer: "Immediate",
        source: "your answer",
        sourceId: "answer.1",
        written: false,
      },
    ],
    observedFieldKeys: [`${step2Url}||field:text:0|Availability`],
    attachments: [],
  });
  const mergedBeforeInvalidation = mergeApplyReviewCards(
    scopeReviewCardToSameOrigin(previous, currentStep2),
    currentStep2,
  )!;
  expect(mergedBeforeInvalidation.letter?.text).toBe(
    "Dear Hiring Team, synthetic letter body.",
  );
  const filtered = filterInvalidatedReviewAttachments(
    mergedBeforeInvalidation,
    [
      {
        origin: "https://ats.example.test",
        pageUrl: step1Url,
        fileName: "cover-letter.pdf",
        reason: "removed",
      },
    ],
    step2Url,
  )!;
  expect(filtered.attachments).toEqual([]);
  expect(filtered.letter).toBeNull();
});
