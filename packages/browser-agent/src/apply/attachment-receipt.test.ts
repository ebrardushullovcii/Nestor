import { describe, expect, test } from "vitest";
import {
  createPrimaryUploadObservationTracker,
  hasObservedFileInputForObservation,
} from "./attachment-receipt";
import { isSameAuxiliaryApplicationRoute } from "./auxiliary-tab-attachments";
import { createAuxiliaryTabFormState } from "./auxiliary-tab-handoff";
import { buildEmployerAuxiliaryPrePressSnapshot } from "./employer-auxiliary-send";
import type { ApplyFormControl, ApplyFormObservation } from "./types";

function makeObservation(
  url: string,
  controls: ApplyFormControl[] = [],
): ApplyFormObservation {
  const origin = new URL(url).origin;
  return {
    url,
    origin,
    title: "Application",
    headings: [],
    step: { label: null, index: null, total: null },
    controls,
    actions: [],
    links: [],
    clickables: [],
    validationErrors: [],
    observedAt: "2026-12-16T10:00:00Z",
    signature: url,
    bodyTextExcerpt: "",
    openedTabs: [],
    blocker: null,
    loading: false,
  };
}

function makeFileControl(ref: string, formIndex = 0): ApplyFormControl {
  return {
    ref,
    kind: "file",
    readOnly: false,
    validationMessage: "",
    questionKind: "other",
    answerControlType: "file",
    label: "Resume",
    groupLabel: "",
    placeholder: "",
    required: false,
    visible: true,
    disabled: false,
    answered: false,
    invalid: false,
    value: "",
    checked: false,
    selectedOptionLabel: "",
    options: [],
    formIndex,
    upload: {
      described: "",
      nearby: "Drag to upload your resume, or browse",
      shown: false,
      inputFiles: [],
    },
  };
}

describe("createPrimaryUploadObservationTracker", () => {
  test("does not taint a no-file-input job modal with a file input seen on an unrelated profile route", () => {
    const tracker = createPrimaryUploadObservationTracker();
    tracker.observe(
      makeObservation("https://board.example/profile/edit", [
        makeFileControl("c0"),
      ]),
    );
    const applyModal = makeObservation(
      "https://board.example/jobs/5314677-software-engineer-full-stack",
      [],
    );
    tracker.observe(applyModal);

    expect(tracker.hasFileInput(applyModal.origin, applyModal.url)).toBe(false);
    expect(
      tracker.buildReceipt({
        observation: applyModal,
        attachments: [],
      }),
    ).toEqual({
      mode: "no_file_input",
      fileInputObserved: false,
      uploadsAttempted: 0,
    });
  });

  test("ignores an off-form file input excluded by includeControl on the sending page", () => {
    const tracker = createPrimaryUploadObservationTracker();
    const offFormFile = makeFileControl("c0", 0);
    const page = makeObservation(
      "https://board.example/jobs/5314677-software-engineer-full-stack",
      [offFormFile],
    );
    tracker.observe(page);

    expect(
      tracker.buildReceipt({
        observation: page,
        attachments: [],
        includeControl: (control) => control.formIndex === 1,
      }),
    ).toEqual({
      mode: "no_file_input",
      fileInputObserved: false,
      uploadsAttempted: 0,
    });
  });

  test("retains fileInputObserved across same-posting multi-step screening transitions", () => {
    const tracker = createPrimaryUploadObservationTracker();
    tracker.observe(
      makeObservation(
        "https://ats.example/company/demo/publication/posting-1",
        [makeFileControl("c0")],
      ),
    );
    const screening = makeObservation(
      "https://ats.example/company/demo/publication/posting-1/screening",
      [],
    );
    tracker.observe(screening);

    expect(tracker.hasFileInput(screening.origin, screening.url)).toBe(true);
    expect(
      tracker.buildReceipt({
        observation: screening,
        attachments: [],
      }),
    ).toEqual({
      mode: "upload_unconfirmed",
      fileInputObserved: true,
      uploadsAttempted: 0,
    });
  });

  test("keeps upload_unconfirmed when an upload was attempted before moving to another posting", () => {
    const tracker = createPrimaryUploadObservationTracker();
    tracker.observe(
      makeObservation("https://ats.example/careers/Apply?jobId=111", [
        makeFileControl("c0"),
      ]),
    );
    tracker.recordUpload("https://ats.example");
    const otherPosting = makeObservation(
      "https://ats.example/careers/Register?jobId=999",
      [],
    );
    tracker.observe(otherPosting);

    expect(
      tracker.buildReceipt({
        observation: otherPosting,
        attachments: [],
      }),
    ).toEqual({
      mode: "upload_unconfirmed",
      fileInputObserved: true,
      uploadsAttempted: 1,
    });
  });

  test("isolates query-parameter job listing routes (job_listing_id) and preserves multi-step screening-questions/step-number transitions", () => {
    const tracker = createPrimaryUploadObservationTracker();
    tracker.observe(
      makeObservation("https://board.example/jobs?job_listing_id=111", [
        makeFileControl("c0"),
      ]),
    );
    const otherListing = makeObservation(
      "https://board.example/jobs?job_listing_id=222",
      [],
    );
    tracker.observe(otherListing);
    expect(tracker.hasFileInput(otherListing.origin, otherListing.url)).toBe(
      false,
    );
    expect(
      tracker.buildReceipt({ observation: otherListing, attachments: [] }),
    ).toEqual({
      mode: "no_file_input",
      fileInputObserved: false,
      uploadsAttempted: 0,
    });

    const step1 =
      "https://ats.example/oneclick-ui/company/demo/publication/posting-1";
    expect(
      isSameAuxiliaryApplicationRoute(step1, `${step1}/screening-questions`),
    ).toBe(true);
    expect(
      isSameAuxiliaryApplicationRoute(step1, `${step1}/preliminary-questions`),
    ).toBe(true);
    expect(isSameAuxiliaryApplicationRoute(step1, `${step1}/step/2`)).toBe(
      true,
    );
    expect(
      isSameAuxiliaryApplicationRoute(
        step1,
        "https://ats.example/oneclick-ui/company/demo/publication/posting-2/screening-questions",
      ),
    ).toBe(false);
  });

  test("auxiliary tab no-file modal ignores mounted off-form file inputs excluded by includeControl", () => {
    const offFormFile = makeFileControl("c0", 0);
    const modalPage = makeObservation(
      "https://board.example/jobs/5314677-software-engineer-full-stack",
      [offFormFile],
    );
    const tabState = createAuxiliaryTabFormState("aux-1");
    tabState.fileInputObserved = true;
    tabState.fileInputRoutes?.add(modalPage.url);

    const noFileSnap = buildEmployerAuxiliaryPrePressSnapshot({
      tabState,
      prePress: modalPage,
      submitReviewAttachments: [],
      attemptedAttachments: new Map(),
      isSafeValue: () => true,
      redactText: (t) => t,
      backingRefs: new Set(),
      includeControl: (control) => control.formIndex === 1,
    });
    expect(noFileSnap?.sendSnapshot.attachmentReceipt).toEqual({
      mode: "no_file_input",
      fileInputObserved: false,
      uploadsAttempted: 0,
    });

    const storedSnap = buildEmployerAuxiliaryPrePressSnapshot({
      savedResume: "Candidate_Resume.pdf",
      tabState,
      prePress: modalPage,
      submitReviewAttachments: [],
      attemptedAttachments: new Map(),
      isSafeValue: () => true,
      redactText: (t) => t,
      backingRefs: new Set(),
      includeControl: (control) => control.formIndex === 1,
    });
    expect(storedSnap?.sendSnapshot.attachmentReceipt).toEqual({
      mode: "stored_profile",
      selectedResumeLabel: "Candidate_Resume.pdf",
      fileInputObserved: false,
      uploadsAttempted: 0,
    });

    const step2 = makeObservation(
      "https://ats.example/oneclick-ui/company/demo/publication/posting-1/screening-questions",
      [],
    );
    expect(
      hasObservedFileInputForObservation({
        observation: step2,
        seenRoutes: new Set([
          "https://ats.example/oneclick-ui/company/demo/publication/posting-1",
        ]),
        uploadsAttempted: 0,
      }),
    ).toBe(true);
  });
});
