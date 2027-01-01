import { createHash } from "node:crypto";
import type {
  ApplicationAttemptQuestion,
  ApplyPersonRequest,
} from "@nestor/contracts";
import { reviewFieldKey } from "../form-state/form-replay";
import { buildPendingQuestion } from "./pending-question";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyRun } from "../run/apply-run";
import type { ApplyFormControl } from "../types";
import {
  cleanNeedsYouPrompt,
  groupedControls,
  groupedPicker,
} from "./handed-controls";

type Handed = Exclude<ApplyPersonRequest, string>;
type GroupRequest = Extract<Handed, { refs: unknown }>;
type FieldRequest = Extract<Handed, { ref: unknown }>;
type PageRequest = Extract<Handed, { onPage: unknown }>;
type AnyRequest = {
  [K in keyof (GroupRequest & FieldRequest)]?:
    | (GroupRequest & FieldRequest)[K]
    | undefined;
};

/** What the model said about the answer: where it belongs and which earlier card it continues. */
export function questionFacts(item: ApplyPersonRequest) {
  const request: AnyRequest =
    typeof item === "object" && ("ref" in item || "refs" in item) ? item : {};
  const {
    existingQuestionId,
    consolidateQuestionIds,
    answerScope,
    profileTarget,
    factKey,
    sameAsTaskId,
    eligibilityKind,
    eligibilityCountry,
    roleSpecific,
  } = request;
  return {
    eligibilityKind,
    links: {
      existingQuestionId,
      consolidateQuestionIds,
      ...(eligibilityCountry ? { eligibilityCountry } : {}),
      ...(roleSpecific !== undefined ? { roleSpecific } : {}),
      ...(answerScope ? { answerScope } : {}),
      ...(profileTarget ? { profileTarget } : {}),
      ...(factKey ? { factKey } : {}),
      ...(sameAsTaskId ? { sameAsTaskId } : {}),
    },
  };
}

type QuestionFacts = ReturnType<typeof questionFacts>;

/** One question over several fields, such as a set of radio buttons. */
export function askAboutGroup(
  run: ApplyRun,
  item: GroupRequest,
  { links, eligibilityKind }: QuestionFacts,
): { question: ApplicationAttemptQuestion } | { refused: string } {
  const observation = run.page;
  const members = groupedControls(run, item.refs);
  const companions = [
    ...(observation?.actions ?? []),
    ...(observation?.clickables ?? []),
  ].filter((element) => item.refs.includes(element.ref));
  const seenRefs = new Set([...members, ...companions].map(({ ref }) => ref));
  if (!observation || item.refs.some((ref) => !seenRefs.has(ref)))
    return {
      refused:
        "A grouped question has a stale or missing ref. Observe the form again.",
    };
  if (
    members.some(
      (control) =>
        control.credentialRole === "password" ||
        control.credentialRole === "one_time_code",
    )
  )
    return {
      refused: "A password or verification code belongs in an on-page handoff.",
    };
  const key = JSON.stringify([
    run.input.application.applicationId,
    observation.url,
    (members.length
      ? members.map((control) => reviewFieldKey(observation, control))
      : companions.map(({ frame, section, label }) =>
          JSON.stringify([frame, section, label]),
        )
    ).sort(),
  ]);
  const first = members[0];
  const radioGroup =
    first?.kind === "radio" &&
    first.choiceGroupKey &&
    (members.length > 1 || companions.length > 0) &&
    members.every(
      (control) =>
        control.kind === "radio" &&
        control.choiceGroupKey === first.choiceGroupKey &&
        JSON.stringify(control.frame) === JSON.stringify(first.frame),
    );
  const picker = groupedPicker(run, members);
  const options = radioGroup
    ? observation.controls
        .filter(
          (control) =>
            control.kind === "radio" &&
            control.choiceGroupKey === first.choiceGroupKey &&
            JSON.stringify(control.frame) === JSON.stringify(first.frame) &&
            control.visible &&
            !control.disabled,
        )
        .map((control) => control.label || control.value)
    : picker
      ? (run.handedOptions.get(picker.ref) ?? picker.options)
      : [];
  const descriptions = members.length
    ? members.map((control) =>
        cleanNeedsYouPrompt(run, questionPrompt(control)),
      )
    : companions.map(({ label }) => cleanNeedsYouPrompt(run, label));
  return {
    question: {
      id: `group_${createHash("sha256").update(key).digest("hex").slice(0, 24)}`,
      prompt: cleanNeedsYouPrompt(run, item.question),
      description: [...new Set(descriptions.filter(Boolean))].join("\n"),
      kind:
        eligibilityKind ??
        (radioGroup ? first : picker)?.questionKind ??
        "other",
      ...links,
      answerControlType: radioGroup
        ? "radio"
        : (picker?.answerControlType ?? "text"),
      isRequired: members.some((control) => control.required),
      detectedAt: run.now().toISOString(),
      answerOptions: [
        ...new Set(options.map((option) => option.trim()).filter(Boolean)),
      ],
      suggestedAnswers: [],
      submittedAnswer: null,
      status: "detected",
    },
  };
}

/** A question about one field on the page. */
export function askAboutField(
  run: ApplyRun,
  input: {
    control: ApplyFormControl;
    askedAs: string | undefined;
    reason: string;
    facts: QuestionFacts;
  },
): ApplicationAttemptQuestion {
  const { control, askedAs, reason } = input;
  const { links, eligibilityKind } = input.facts;
  const built = buildPendingQuestion({
    control,
    observation: run.page!,
    siblings: run.page!.controls,
    jobId: run.input.application.jobId,
    detectedAt: run.now().toISOString(),
    suggestion: null,
    reason,
  });
  const customPrompt = askedAs ? cleanNeedsYouPrompt(run, askedAs) : "";
  const originalPrompt = cleanNeedsYouPrompt(run, built.prompt);
  return {
    ...built,
    prompt: customPrompt || originalPrompt,
    ...(customPrompt && originalPrompt && originalPrompt !== customPrompt
      ? { description: originalPrompt }
      : {}),
    kind: eligibilityKind ?? built.kind,
    ...links,
  };
}

/** A step only the person can take on the open page. */
export function askOnPage(
  handoff: PageRequest | null,
  credentialRole: ApplyFormControl["credentialRole"],
): ApplyRun["pauses"][number] {
  const kind = handoff
    ? handoff.onPage
    : credentialRole === "one_time_code"
      ? "mfa"
      : "sign_in";
  const detail = handoff
    ? handoff.instructions
    : "Enter the missing secret on the open website, then continue.";
  return {
    code: "page_blocked",
    summary: detail,
    question: null,
    blocker: {
      code:
        kind === "sign_in"
          ? "site_login_required"
          : kind === "mfa" || kind === "passkey"
            ? "multi_factor_required"
            : kind === "own_browser"
              ? "browser_blocked"
              : kind === "other"
                ? "person_step_required"
                : "security_challenge",
      requiresPerson: true,
      summary: detail,
      detail,
      nextActionLabel:
        kind === "own_browser" ? "Open in my browser" : "Open the application",
    },
  };
}

/** A question the model asked in words, with no field behind it. */
export function askInWords(
  run: ApplyRun,
  index: number,
  item: string,
): ApplicationAttemptQuestion {
  return {
    id: `named_${createHash("sha256").update(`${run.input.application.applicationId}|${index}|${item}`).digest("hex").slice(0, 24)}`,
    prompt: cleanNeedsYouPrompt(run, item),
    kind: "other",
    answerControlType: "text",
    isRequired: true,
    detectedAt: run.now().toISOString(),
    answerOptions: [],
    suggestedAnswers: [],
    submittedAnswer: null,
    status: "detected",
  };
}
