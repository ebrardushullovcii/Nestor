import { expect, test } from "vitest";
import { meaningHash, meaningTargetHash } from "./answer-meaning";
import { buildApplyFormObservation } from "./page-hands";
import { buildPendingQuestion } from "./policy-executor";
import type { ApplyFormControl } from "./types";

const field = (): ApplyFormControl => ({
  ref: "c0",
  kind: "text",
  label: "Hours personally available on Saturday",
  groupLabel: "",
  placeholder: "",
  required: true,
  disabled: false,
  readOnly: false,
  visible: true,
  value: "",
  checked: false,
  options: [],
  selectedOptionLabel: "",
  invalid: false,
  validationMessage: "",
  questionKind: "other",
  answerControlType: "text",
  answered: false,
});

test("pending current-field binding survives the question contract", () => {
  const control = field();
  const page = buildApplyFormObservation(
    {
      url: "http://127.0.0.1:47950/apply/42",
      title: "Apply",
      bodyText: "Saturday work only",
      controls: [],
      actions: [],
      clickables: [],
      headings: [],
      links: [],
      openedTabs: [],
      loading: false,
      validationErrors: [],
      stepLabel: null,
    },
    "2026-11-05T00:00:00Z",
  );
  const question = buildPendingQuestion({
    control,
    observation: { ...page, controls: [control] },
    siblings: [control],
    jobId: "42",
    detectedAt: "2026-11-05T00:00:00Z",
    suggestion: null,
  });
  expect(question.currentFieldBinding).toMatchObject({
    targetHash: meaningTargetHash(control, [control]),
    instructionsHash: meaningHash("Saturday work only"),
  });
});
