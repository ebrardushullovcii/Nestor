import { createHash } from "node:crypto";
import {
  rememberVerificationSecret,
  verificationHistoryIsPrivate,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import {
  describeBrowserError,
  isOpaqueControlValue,
  sanitizeReviewGroundingEntries,
} from "@nestor/contracts";
import type {
  ApplyControlValueReadability,
  ApplyPersonRequest,
  ApplicationAttemptQuestion,
  StoredApplyPickerAttempt,
  ApplyWriteResult,
} from "@nestor/contracts";
import { meaningHash, meaningTargetHash } from "./answer-meaning";
import { storedFacts } from "./application-facts";
import { inferActionKind, normalizeSignal } from "./control-classification";
import {
  formatBoundedOfferedOptions,
  formatBoundedOptionList,
  formatBoundedPickerInspection,
  LARGE_PICKER_OPTION_LIMIT,
  type BoundedPickerInspectionView,
  type BoundedPickerOptionsInput,
  type StoreContextPart,
} from "./picker-options";
import { observedCommittedCallingCode } from "./phone-answer";
import { questionPrompt } from "./question-text";
import {
  buildCoverLetterRequest,
  coverLetterDeliveryFor,
  requiredLetterFileType,
} from "./cover-letter";
import type {
  ApplyAgentConfig,
  ApplyAnswer,
  ApplyAttachedDocument,
  ApplyDocument,
  ApplyFilledControl,
  ApplyFormControl,
  ApplyFormObservation,
  ApplyProposal,
} from "./types";
export { questionPrompt } from "./question-text";

/** State records actions; it never decides whether the model may act. */
export interface ApplyGuardState {
  hasWritten: boolean;
  lastFieldLabel: string | null;
  notes: string[];
}
export function createApplyGuardState(
  _earlier: readonly StoredApplyPickerAttempt[] = [],
): ApplyGuardState {
  void _earlier;
  return { hasWritten: false, lastFieldLabel: null, notes: [] };
}
export interface ApplyExecutorDeps {
  seenObservation?: ApplyFormObservation;
  /** True only when `seenObservation` came from an immediately preceding `observe()` with no intervening browser work. */
  reuseSeenObservation?: boolean;
  /** When true (inside a multi-field fill_fields batch), skip the post-write full-page observe() for succeeded non-lookup field writes; caller flushes one observe() after the batch. */
  deferObserve?: boolean;
  config: ApplyAgentConfig;
  now: () => Date;
  guardState: ApplyGuardState;
  storeContextPart?: StoreContextPart;
  onProgress?: () => void;
  openSendForClick?: (
    observation: ApplyFormObservation,
    ref: string,
  ) => string | undefined;
}
type OpenSendPress = {
  sendCallId: string;
  requests: NonNullable<ApplyWriteResult["clickFacts"]>["requestsAfterClick"];
};
export type ApplyExecutionOutcome =
  | { kind: "observed"; observation: ApplyFormObservation }
  | { kind: "read"; text: string; observation: ApplyFormObservation }
  | {
      kind: "filled";
      filled: ApplyFilledControl;
      stateNote?: string;
      valueReadability?: ApplyControlValueReadability;
      observation: ApplyFormObservation;
      /** True when the post-write full-page observe() was deferred for batch flushing. */
      observationDeferred?: boolean;
    }
  | {
      kind: "attached";
      attachment: ApplyAttachedDocument;
      attachedControlRef?: string;
      observation: ApplyFormObservation;
    }
  | {
      kind: "moved";
      note: string;
      observation: ApplyFormObservation;
      progress: boolean;
      clickFacts?: ApplyWriteResult["clickFacts"];
      openSendPress?: OpenSendPress;
    }
  | {
      kind: "refused";
      reason: string;
      observation: ApplyFormObservation;
      uploadFailed?: boolean;
      clickFacts?: ApplyWriteResult["clickFacts"];
      openSendPress?: OpenSendPress;
    }
  | {
      kind: "ready_to_send";
      finalActionRef: string;
      finalActionLabel: string;
      observation: ApplyFormObservation;
    }
  | {
      kind: "finished";
      reason: string;
      stuck: boolean;
      needsPerson: boolean;
      applicationClosed?: boolean;
      duplicateOfApplication?: number;
      forPerson?: ApplyPersonRequest[];
    };

function questionIdFor(
  control: ApplyFormControl,
  jobId: string,
  siblings: readonly ApplyFormControl[] = [],
): string {
  const identity = (candidate: ApplyFormControl): string =>
    candidate.kind === "radio" && candidate.choiceGroupKey
      ? `radio|${candidate.choiceGroupKey}`
      : `${normalizeSignal(candidate.groupLabel)}|${normalizeSignal(candidate.label)}|${candidate.kind}`;
  const digest = (value: string): string => {
    let hash = 2166136261;
    for (const character of value) {
      hash ^= character.codePointAt(0) ?? 0;
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  };
  const semanticIdentity =
    control.kind === "radio"
      ? `${control.groupLabel || "choice"} ${control.kind}`
      : `${control.groupLabel} ${control.label} ${control.kind}`;
  const slug = semanticIdentity
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 60);
  const same = siblings.filter(
    (candidate) => identity(candidate) === identity(control),
  );
  const ordinal = same.findIndex((candidate) => candidate.ref === control.ref);
  const choiceSuffix =
    (control.kind === "radio" ||
      control.answerControlType === "multi_choice") &&
    control.choiceGroupKey
      ? `_${digest(control.choiceGroupKey)}`
      : "";
  const suffix =
    (control.repeatedQuestion
      ? `_repeat_${digest(control.repeatedQuestion.step)}`
      : "") +
    (choiceSuffix || (same.length > 1 && ordinal > 0 ? `_${ordinal + 1}` : ""));
  return `question_${jobId}_${slug || "field"}${suffix}`;
}

export function buildPendingQuestion(input: {
  control: ApplyFormControl;
  observation?: ApplyFormObservation;
  jobId: string;
  detectedAt: string;
  suggestion: ApplyAnswer | null;
  siblings?: readonly ApplyFormControl[];
  /** Why stored answers did not settle it, said beside the question. */
  reason?: string | null;
  askReason?: ApplicationAttemptQuestion["askReason"];
}): ApplicationAttemptQuestion {
  const { control, suggestion } = input;
  const note = input.reason?.trim() || null;
  const radioSiblings =
    control.kind === "radio" && control.choiceGroupKey
      ? (input.siblings ?? []).filter(
          (candidate) =>
            candidate.kind === "radio" &&
            candidate.choiceGroupKey === control.choiceGroupKey,
        )
      : [];
  const answerOptions =
    radioSiblings.length > 0
      ? radioSiblings.map((candidate) => candidate.label || candidate.value)
      : control.options;
  return {
    ...(input.observation?.url
      ? {
          currentFieldBinding: {
            pageUrl: input.observation.url,
            targetHash: meaningTargetHash(
              control,
              input.siblings ?? input.observation.controls,
            ),
            instructionsHash: meaningHash(
              input.observation.bodyTextForQuestions ??
                input.observation.bodyTextExcerpt ??
                "",
            ),
          },
        }
      : {}),
    id: questionIdFor(control, input.jobId, input.siblings ?? []),
    askReason:
      input.askReason ??
      (note
        ? {
            kind: "no_source",
            detail: note.slice(0, 4000),
          }
        : {
            kind: "no_source",
            detail:
              "No applicable saved answer or Profile fact answered this question.",
          }),
    prompt: questionPrompt(control),
    ...(control.repeatedQuestion ? { repeatedAtDifferentStep: true } : {}),
    kind: control.questionKind,
    answerControlType: control.answerControlType,
    ...(control.inputConstraints
      ? { inputConstraints: control.inputConstraints }
      : {}),
    isRequired: control.required,
    detectedAt: input.detectedAt,
    // A list's blank first choice is not an answer anyone could give.
    answerOptions: answerOptions.filter((option) => option.trim().length > 0),
    suggestedAnswers: suggestion
      ? [
          {
            id: `${questionIdFor(control, input.jobId, input.siblings ?? [])}_suggestion`,
            text: suggestion.value,
            sourceKind:
              suggestion.sourceKind === "answer_library"
                ? "user"
                : suggestion.sourceKind === "generated"
                  ? "prior_answer"
                  : "profile",
            sourceId: suggestion.sourceId,
            confidenceLabel: null,
            provenance: [
              {
                id: `${questionIdFor(control, input.jobId, input.siblings ?? [])}_source`,
                sourceKind:
                  suggestion.sourceKind === "answer_library"
                    ? "user"
                    : suggestion.sourceKind === "generated"
                      ? "prior_answer"
                      : "profile",
                sourceId: suggestion.sourceId,
                label: suggestion.provenanceLabel,
                snippet: null,
              },
            ],
          },
        ]
      : [],
    ...(note ? { note } : {}),
    submittedAnswer: null,
    status: "detected",
  };
}

/** The record's phrase for a value the model entered without a stored source. */
const CHOSEN_ANSWER_SOURCE = "chosen for this application";

/**
 * Resolve the source the model cited. The value on the page is recorded
 * separately, since a source can be adapted or combined with other facts.
 */
export function citedStoredSource(
  config: ApplyAgentConfig,
  sourceId: string,
): Pick<ApplyAnswer, "sourceKind" | "provenanceLabel"> | null {
  if (sourceId.startsWith("employerAnswer.")) {
    // The person's answer given for another role at this employer.
    const earlier = config.earlierQuestionAnswers?.find(
      (entry) => entry.storedFactId === sourceId && entry.priorRole,
    );
    return earlier?.priorRole
      ? {
          sourceKind: "answer_library",
          provenanceLabel: `your answer for ${earlier.priorRole.title} at ${earlier.priorRole.company}`,
        }
      : null;
  }
  if (
    !sourceId.startsWith("profile.") &&
    !sourceId.startsWith("answerLibrary.")
  )
    return null;
  const fact = storedFacts(config.sources, {
    payDisclosed: config.authority.salaryDisclosure === "answer_from_profile",
  }).find((entry) => entry.sourceId === sourceId);
  if (!fact) return null;
  const saved =
    fact.sourceKind === "answer_library"
      ? config.sources.reusableAnswers.find(
          (answer) => `answerLibrary.${answer.id}` === sourceId,
        )
      : undefined;
  return {
    sourceKind: fact.sourceKind,
    // The same words the review uses when a grounding note names this answer.
    provenanceLabel: saved
      ? `your saved answer "${saved.question}"`
      : fact.provenanceLabel,
  };
}

export function approvedApplicationLetter(
  config: ApplyAgentConfig,
  _control: ApplyFormControl,
): string | undefined {
  void _control;
  return config.sources.approvedLetterText;
}
type LetterOutcome =
  | {
      kind: "ok";
      letter: {
        text: string;
        document: ApplyDocument | null;
        groundedIn: string[];
      };
    }
  | { kind: "stop"; outcome: ApplyExecutionOutcome };

/**
 * Gets the one letter for this application.
 *
 * Written once and handed back unchanged after that, so a form that asks for a
 * file and a form that asks for a box never end up with two different letters.
 */
async function provideApplicationLetter(
  deps: ApplyExecutorDeps,
  control: ApplyFormControl,
): Promise<LetterOutcome> {
  const { config } = deps;
  const letters = config.letters;
  const approvedText = approvedApplicationLetter(config, control);

  if (!letters && approvedText && control.kind !== "file") {
    return {
      kind: "ok",
      letter: {
        text: approvedText,
        document: null,
        groundedIn: ["your letter for this application"],
      },
    };
  }
  if (!letters) {
    return {
      kind: "stop",
      outcome: {
        kind: "refused",
        reason: "Job Finder has no letter for this application.",
        observation: await config.hands.observe(),
      },
    };
  }

  const request = applicationLetterRequest(config, control);
  const produced = await letters.provide(request);

  if (!produced.ok)
    return {
      kind: "stop",
      outcome: {
        kind: "refused",
        reason: produced.reason,
        observation: await config.hands.observe(),
      },
    };

  return {
    kind: "ok",
    letter: {
      text: produced.text,
      document: produced.document,
      groundedIn: approvedText
        ? ["your letter for this application"]
        : request.groundedIn,
    },
  };
}

/** What the page says about the field a letter answers: its question, help text and limit. */
export function letterFormControl(control: ApplyFormControl): {
  ref: string;
  question: string;
  hint?: string;
  maxLength?: number;
} {
  const hint = control.hint?.trim();
  return {
    ref: control.ref,
    question: questionPrompt(control),
    ...(hint ? { hint } : {}),
    ...(control.maxLength && control.maxLength > 0
      ? { maxLength: control.maxLength }
      : {}),
  };
}

/** The same local draft request is used while filling and at the guarded write. */
export function applicationLetterRequest(
  config: ApplyAgentConfig,
  control: ApplyFormControl,
): Parameters<NonNullable<ApplyAgentConfig["letters"]>["provide"]>[0] {
  const approvedText = approvedApplicationLetter(config, control);
  return {
    ...buildCoverLetterRequest({
      sources: config.sources,
      preference: config.letters!.preference,
    }),
    purpose: "cover_letter",
    formControl: letterFormControl(control),
    delivery: coverLetterDeliveryFor(control),
    fileType: requiredLetterFileType(control),
    ...(config.signal ? { signal: config.signal } : {}),
    ...(approvedText ? { approvedText } : {}),
  };
}

/** Browser facts describe the result; they do not approve or veto the action. */
function writeFacts(
  result: ApplyWriteResult,
  after?: ApplyFormObservation,
  ref?: string,
  privateField = false,
  options?: BoundedPickerOptionsInput,
): string {
  const control = after?.controls.find((entry) => entry.ref === ref);
  if (
    privateField ||
    control?.credentialRole === "password" ||
    control?.credentialRole === "one_time_code"
  )
    return control
      ? ` Credential field ${control.answered ? "has a value" : "is empty"}.`
      : "";
  const state = control
    ? (() => {
        const next: NonNullable<ApplyWriteResult["controlState"]> & {
          committedCallingCode?: string;
        } = {
          present: true,
          value: control.value,
        };
        if (control.kind === "checkbox" || control.kind === "radio") {
          next.checked = control.checked;
        }
        if (control.selectedItems !== undefined) {
          next.selectedItems = [...control.selectedItems];
        }
        if (
          control.kind === "select" &&
          control.selectedItems &&
          control.selectedItems.length > 0
        ) {
          next.selectedOptions = [...control.selectedItems];
        } else if (control.selectedOptionLabel) {
          next.selectedOptions = [control.selectedOptionLabel];
        }
        if (
          control.valueReadability === "opaque" ||
          control.valueReadability === "unreadable"
        ) {
          next.valueReadability = control.valueReadability;
        }
        const committedCallingCode = observedCommittedCallingCode(control);
        if (committedCallingCode) {
          next.committedCallingCode = committedCallingCode;
        }
        return next;
      })()
    : result.controlState;
  const readabilityNote =
    state?.valueReadability === "opaque"
      ? " Value readability: opaque internal value (visible selection label could not be read; distinct from empty)."
      : state?.valueReadability === "unreadable"
        ? " Value readability: unreadable custom control (visible selection could not be read from DOM; distinct from empty)."
        : "";
  const query = options?.query?.trim() || control?.value.trim() || undefined;
  const boundedOptionList = result.optionList
    ? formatBoundedOptionList(result.optionList, {
        query,
        storeContextPart: options?.storeContextPart,
      })
    : null;
  return (
    (state ? ` Control state: ${JSON.stringify(state)}.` : "") +
    readabilityNote +
    (boundedOptionList
      ? ` Option list: ${JSON.stringify(boundedOptionList)}.`
      : "")
  );
}

function formatReadbackItems(items: readonly string[]): string {
  return items.length === 1 ? (items[0] ?? "") : JSON.stringify(items);
}

function readableValue(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  return trimmed && !isOpaqueControlValue(trimmed) ? trimmed : "";
}

function readBackFilledValue(
  proposal: Extract<ApplyProposal, { tool: "type" | "select" }>,
  result: Extract<ApplyWriteResult, { ok: true }>,
  observedControl: ApplyFormControl | undefined,
  readability: ApplyControlValueReadability | undefined,
): string {
  if (readability === "opaque" || readability === "unreadable") return "";
  if (observedControl) {
    const observedItems = observedControl.selectedItems?.filter(
      (item) => item.trim().length > 0,
    );
    if (observedItems)
      return observedItems.length ? formatReadbackItems(observedItems) : "";
    const observedLabel = observedControl.selectedOptionLabel.trim();
    if (proposal.tool === "select") {
      if (!observedControl.answered) return "";
      return observedLabel || readableValue(observedControl.value);
    }
    if (observedControl.kind === "combobox" && observedLabel)
      return observedLabel;
    const observedValue = observedControl.value;
    if (
      (observedControl.kind === "select" ||
        observedControl.kind === "combobox") &&
      isOpaqueControlValue(observedValue)
    )
      return observedLabel;
    return observedValue.trim() ? observedValue : observedLabel;
  }
  const stateItems = result.controlState?.selectedItems?.filter(
    (item) => item.trim().length > 0,
  );
  if (stateItems)
    return stateItems.length ? formatReadbackItems(stateItems) : "";
  const stateOptions = result.controlState?.selectedOptions
    ?.map((option) => option.trim())
    .filter(Boolean);
  if (stateOptions?.length) return formatReadbackItems(stateOptions);
  if (proposal.tool === "select") return readableValue(result.observedValue);
  return result.observedValue;
}

function offeredOptionsFact(
  result: Extract<ApplyWriteResult, { ok: false }>,
  options?: BoundedPickerOptionsInput,
): string {
  if (!result.offeredOptions?.length) return "";
  // For large pickers, Option list already carries the bounded/archived options.
  if (
    result.offeredOptions.length > LARGE_PICKER_OPTION_LIMIT &&
    result.optionList?.options.length
  ) {
    return "";
  }
  const formatted = formatBoundedOfferedOptions(result.offeredOptions, options);
  return formatted ? ` Offered options: ${formatted}.` : "";
}

/** Execute the model's call and return the browser result, in every apply mode. */
export async function executeApplyProposal(
  proposal: ApplyProposal,
  _seenSignature: string,
  deps: ApplyExecutorDeps,
): Promise<ApplyExecutionOutcome> {
  const { config } = deps;
  config.signal?.throwIfAborted();
  if (proposal.tool === "finish")
    return {
      kind: "finished",
      reason: proposal.reason,
      stuck: proposal.stuck === true,
      needsPerson: proposal.needsPerson === true,
      applicationClosed: proposal.applicationClosed === true,
      ...(proposal.duplicateOfApplication
        ? { duplicateOfApplication: proposal.duplicateOfApplication }
        : {}),
      forPerson: proposal.forPerson ?? [],
    };
  const observation =
    deps.reuseSeenObservation &&
    deps.seenObservation &&
    proposal.tool !== "observe" &&
    proposal.tool !== "read_text" &&
    proposal.tool !== "submit_application"
      ? deps.seenObservation
      : await config.hands.observe();
  const failed = (
    reason: string,
    uploadFailed = false,
  ): Extract<ApplyExecutionOutcome, { kind: "refused" }> => ({
    kind: "refused",
    reason,
    observation,
    ...(uploadFailed ? { uploadFailed } : {}),
  });
  const control =
    "ref" in proposal
      ? (observation.controls.find((c) => c.ref === proposal.ref) ??
        deps.seenObservation?.controls.find((c) => c.ref === proposal.ref))
      : undefined;
  const at = deps.now().toISOString();
  if (proposal.tool === "observe") return { kind: "observed", observation };
  if (proposal.tool === "inspect_pickers") {
    const { inspectPicker } = config.hands;
    if (!inspectPicker)
      return failed(
        "Picker inspection is unavailable in this browser session.",
      );
    const pickers: (
      | ({ ref: string; label: string } & BoundedPickerInspectionView)
      | { ref: string; label?: string; error: string }
    )[] = [];
    const controls = new Map(
      observation.controls.map((control) => [control.ref, control]),
    );
    const proposalQuery = proposal.query?.trim() || undefined;
    let inspectedAny = false;
    for (const ref of new Set(proposal.refs)) {
      config.signal?.throwIfAborted();
      const control = controls.get(ref);
      if (!control) {
        pickers.push({
          ref,
          error: "Stale or missing control; observe again.",
        });
        deps.onProgress?.();
        continue;
      }
      inspectedAny = true;
      const label = questionPrompt(control);
      try {
        const inspectOptions =
          proposalQuery || config.signal || deps.onProgress
            ? {
                ...(proposalQuery ? { query: proposalQuery } : {}),
                ...(config.signal ? { signal: config.signal } : {}),
                ...(deps.onProgress ? { onProgress: deps.onProgress } : {}),
              }
            : undefined;
        const inspected = inspectOptions
          ? await inspectPicker(ref, inspectOptions)
          : await inspectPicker(ref);
        const query = proposalQuery || control.value.trim() || undefined;
        pickers.push({
          ref,
          label,
          ...formatBoundedPickerInspection(inspected, {
            query,
            storeContextPart: deps.storeContextPart,
          }),
        });
      } catch (error) {
        config.signal?.throwIfAborted();
        pickers.push({
          ref,
          label,
          error: describeBrowserError(
            error,
            "The picker could not be inspected.",
          ),
        });
      } finally {
        deps.onProgress?.();
      }
    }
    return {
      kind: "read",
      text: JSON.stringify({ pickers }),
      observation: inspectedAny ? await config.hands.observe() : observation,
    };
  }
  if (proposal.tool === "read_text")
    return {
      kind: "read",
      text: await config.hands.readText(proposal.ref),
      observation,
    };
  if (proposal.tool === "submit_application")
    return {
      kind: "ready_to_send",
      finalActionRef: proposal.ref,
      finalActionLabel:
        [
          ...observation.actions,
          ...observation.clickables,
          ...observation.links,
          ...observation.controls,
        ].find((c) => c.ref === proposal.ref)?.label ?? proposal.ref,
      observation,
    };
  if (
    proposal.tool === "type" ||
    proposal.tool === "select" ||
    proposal.tool === "set_checkbox" ||
    proposal.tool === "upload"
  ) {
    // A ref can name a live control exposed as a clickable (for example a
    // closed-root checkbox). Its browser result decides whether the call works.
    if (!control) {
      let result: ApplyWriteResult;
      let uploadedAttachment:
        | Extract<ApplyExecutionOutcome, { kind: "attached" }>["attachment"]
        | undefined;
      if (proposal.tool === "upload") {
        const actionTarget = observation.actions.find(
          (entry) => entry.ref === proposal.ref,
        );
        const clickableTarget = observation.clickables.find(
          (entry) => entry.ref === proposal.ref,
        );
        if (
          (actionTarget &&
            (actionTarget.submitsForm || actionTarget.kind === "final")) ||
          (clickableTarget &&
            inferActionKind(clickableTarget.label) === "final")
        ) {
          return failed(
            "This control submits the form and cannot be used as a file upload target. Use submit_application for final submission, or upload on the file input or dropzone.",
            true,
          );
        }
        const document = config.sources.documents.find(
          (item) => item.id === proposal.documentId,
        );
        if (!document)
          return failed(
            `No document with id ${proposal.documentId} is available. Inspect list_application_documents or create a document.`,
            true,
          );
        const bytes = await document.loadBytes();
        config.signal?.throwIfAborted();
        result = await config.hands.uploadFile(proposal.ref, {
          name: document.fileName,
          mimeType: document.mimeType,
          bytes,
          ...(proposal.method ? { method: proposal.method } : {}),
        });
        if (result.ok) {
          const boundControlRef = result.attachedControlRef;
          const resolvedControl = boundControlRef
            ? observation.controls.find(
                (entry) =>
                  entry.kind === "file" && entry.ref === boundControlRef,
              )
            : undefined;
          const targetLabel =
            (resolvedControl ? questionPrompt(resolvedControl) : undefined) ||
            [
              ...observation.actions,
              ...observation.clickables,
              ...observation.links,
            ]
              .find((entry) => entry.ref === proposal.ref)
              ?.label.trim() ||
            "Attachment";
          uploadedAttachment = {
            documentId: document.id,
            savedSha256: createHash("sha256").update(bytes).digest("hex"),
            fileName: document.fileName,
            label: document.label,
            controlLabel: targetLabel,
            at,
            ...(document.reviewText ? { reviewText: document.reviewText } : {}),
          };
        }
      } else {
        config.signal?.throwIfAborted();
        const selectOptions =
          config.signal || deps.onProgress
            ? {
                ...(config.signal ? { signal: config.signal } : {}),
                ...(deps.onProgress ? { onProgress: deps.onProgress } : {}),
              }
            : undefined;
        result =
          proposal.tool === "type"
            ? await config.hands.fillText(proposal.ref, proposal.text)
            : proposal.tool === "select"
              ? config.hands.selectOption
                ? await config.hands.selectOption(
                    proposal.ref,
                    proposal.option,
                    selectOptions,
                  )
                : await config.hands.chooseOption(proposal.ref, proposal.option)
              : await config.hands.setToggle(proposal.ref, proposal.checked);
      }
      const after = await config.hands.observe();
      const query =
        proposal.tool === "type"
          ? proposal.text
          : proposal.tool === "select"
            ? proposal.option
            : undefined;
      const factOptions = {
        query,
        storeContextPart: deps.storeContextPart,
      };
      if (!result.ok)
        return {
          ...failed(
            result.error +
              writeFacts(result, after, proposal.ref, false, factOptions) +
              offeredOptionsFact(result, factOptions),
            proposal.tool === "upload",
          ),
          observation: after,
        };
      deps.guardState.hasWritten = true;
      if (uploadedAttachment) {
        return {
          kind: "attached",
          attachment: uploadedAttachment,
          ...(result.ok && result.attachedControlRef
            ? { attachedControlRef: result.attachedControlRef }
            : {}),
          observation: after,
        };
      }
      return {
        kind: "moved",
        note: `Completed ${proposal.tool}: ${result.observedValue}.${writeFacts(result, after, proposal.ref, false, factOptions)}`,
        observation: after,
        progress: observation.signature !== after.signature,
      };
    }
    if (control.credentialRole === "password")
      return failed(
        "Use the vault for saved secrets. A missing secret must be entered on the open page; never include it in a model tool call.",
      );
    let document: ApplyDocument | undefined;
    let value =
      proposal.tool === "type"
        ? proposal.text
        : proposal.tool === "select"
          ? proposal.option
          : proposal.tool === "set_checkbox"
            ? control.kind === "radio"
              ? control.label || control.value
              : proposal.checked
                ? "Yes"
                : "No"
            : "";
    if (
      (proposal.tool === "type" && proposal.text === "letter") ||
      (proposal.tool === "upload" &&
        (proposal.documentId === "letter" ||
          proposal.documentId === "approved_application_letter"))
    ) {
      const produced = await provideApplicationLetter(deps, control);
      if (produced.kind !== "ok") return produced.outcome;
      value = produced.letter.text;
      document = produced.letter.document
        ? {
            ...produced.letter.document,
            reviewText: {
              text: produced.letter.text,
              groundedIn: produced.letter.groundedIn,
            },
          }
        : undefined;
    }
    if (proposal.tool === "upload") {
      document ??= config.sources.documents.find(
        (d) => d.id === proposal.documentId,
      );
      if (!document)
        return failed(
          `No document with id ${proposal.documentId} is available. Inspect list_application_documents or create a document.`,
          true,
        );
      const bytes = await document.loadBytes();
      config.signal?.throwIfAborted();
      const result = await config.hands.uploadFile(proposal.ref, {
        name: document.fileName,
        mimeType: document.mimeType,
        bytes,
        ...(proposal.method ? { method: proposal.method } : {}),
      });
      const after = await config.hands.observe();
      if (!result.ok)
        return { ...failed(result.error, true), observation: after };
      deps.guardState.hasWritten = true;
      return {
        kind: "attached",
        attachment: {
          documentId: document.id,
          savedSha256: createHash("sha256").update(bytes).digest("hex"),
          fileName: document.fileName,
          label: document.label,
          controlLabel: questionPrompt(control),
          at,
          ...(document.reviewText ? { reviewText: document.reviewText } : {}),
        },
        ...(result.attachedControlRef
          ? { attachedControlRef: result.attachedControlRef }
          : {}),
        observation: after,
      };
    }
    config.signal?.throwIfAborted();
    const isObservedMailboxWrite =
      proposal.tool === "type" &&
      verificationHistoryIsPrivate() &&
      wasObservedInPrivateMailbox(value);
    const isVerificationInput =
      control.credentialRole === "one_time_code" ||
      control.verificationCodeBox === true ||
      isObservedMailboxWrite;
    if (isVerificationInput) rememberVerificationSecret(value, proposal.ref);
    const selectOptions =
      config.signal || deps.onProgress
        ? {
            ...(config.signal ? { signal: config.signal } : {}),
            ...(deps.onProgress ? { onProgress: deps.onProgress } : {}),
          }
        : undefined;
    const result =
      proposal.tool === "type"
        ? await config.hands.fillText(proposal.ref, value)
        : proposal.tool === "select"
          ? config.hands.selectOption
            ? await config.hands.selectOption(
                proposal.ref,
                value,
                selectOptions,
              )
            : await config.hands.chooseOption(proposal.ref, value)
          : await config.hands.setToggle(proposal.ref, proposal.checked);
    const selectConfirmedFromState = (res: ApplyWriteResult): boolean => {
      if (!res.ok) return false;
      const cs = res.controlState;
      if (!cs) return true;
      if (cs.present === false) return false;
      if (
        cs.valueReadability === "opaque" ||
        cs.valueReadability === "unreadable"
      )
        return true;
      return Boolean(
        cs.selectedOptions?.some((option) => option.trim()) ||
          cs.selectedItems?.some((item) => item.trim()) ||
          (cs.value !== undefined && cs.value.trim().length > 0),
      );
    };
    const canDeferObserve = Boolean(
      deps.deferObserve &&
        result.ok &&
        !isVerificationInput &&
        result.controlState?.present !== false &&
        control.nativePhoneCountry === undefined &&
        !(
          proposal.tool === "type" &&
          (control.kind === "combobox" ||
            control.selectedItems !== undefined ||
            result.optionList !== undefined ||
            result.controlState?.selectedItems !== undefined)
        ) &&
        !(proposal.tool === "select" && !selectConfirmedFromState(result)),
    );
    const after = canDeferObserve
      ? observation
      : await config.hands.observe();
    const factOptions = {
      query:
        proposal.tool === "type" || proposal.tool === "select"
          ? value
          : undefined,
      storeContextPart: deps.storeContextPart,
    };
    if (!result.ok)
      return {
        ...failed(
          (isVerificationInput
            ? "The verification input did not accept the write."
            : result.error) +
            writeFacts(
              result,
              after,
              proposal.ref,
              isVerificationInput,
              factOptions,
            ) +
            (!isVerificationInput
              ? offeredOptionsFact(result, factOptions)
              : ""),
        ),
        observation: after,
      };
    const observedControl = canDeferObserve
      ? undefined
      : after.controls.find((entry) => entry.ref === proposal.ref);
    const valueReadability = observedControl
      ? observedControl.valueReadability
      : result.controlState?.valueReadability;
    const selectNotKept =
      proposal.tool === "select" &&
      (observedControl
        ? !observedControl.answered &&
          valueReadability !== "opaque" &&
          valueReadability !== "unreadable" &&
          (result.controlState !== undefined ||
            observedControl.selectedItems !== undefined)
        : result.controlState?.present === false ||
          (result.controlState?.value === "" &&
            !result.controlState.selectedOptions?.some((option) =>
              option.trim(),
            ) &&
            !result.controlState.selectedItems?.some((item) => item.trim()) &&
            result.controlState.valueReadability !== "opaque" &&
            result.controlState.valueReadability !== "unreadable"));
    if (selectNotKept) {
      return {
        ...failed(
          `The picker did not keep "${proposal.option}" selected.` +
            writeFacts(result, after, proposal.ref, false, factOptions),
        ),
        observation: after,
      };
    }
    deps.guardState.hasWritten = true;
    if (isVerificationInput)
      return {
        kind: "moved",
        note: "Entered the emailed verification code (value omitted).",
        observation: after,
        progress: true,
      };
    deps.guardState.lastFieldLabel = questionPrompt(control);
    // A redraw can remove the editor before either read. The keystrokes
    // alone cannot tell us which item, if any, the picker kept.
    if (
      proposal.tool === "type" &&
      proposal.text.trim() &&
      !canDeferObserve &&
      !observedControl &&
      (control.selectedItems !== undefined ||
        result.controlState?.selectedItems !== undefined) &&
      !result.controlState?.selectedItems?.length &&
      !result.controlState?.selectedOptions?.length
    )
      return {
        kind: "moved",
        note: "Entered search text. The picker changed before a selection could be read back.",
        observation: after,
        progress: true,
      };
    // A field may cite a single stored ID in groundedIn instead of the
    // dedicated argument. Resolve only a complete ID supplied to the model.
    // A list of several sources has no implicit primary source.
    const reference = proposal.groundedIn?.length === 1
      ? proposal.groundedIn[0]
      : undefined;
    const citedId = proposal.storedFactId ?? reference;
    const source = citedId ? citedStoredSource(config, citedId) : null;
    const sourceId = proposal.storedFactId ??
      (source && reference ? reference : `chosen.${control.ref}`);
    const checkedNow = observedControl
      ? observedControl.checked
      : result.controlState?.checked;
    if (proposal.tool === "set_checkbox" && checkedNow !== undefined) {
      value =
        control.kind === "radio"
          ? checkedNow
            ? control.label || control.value
            : ""
          : checkedNow
            ? "Yes"
            : "No";
    }
    const savedAnswersById = new Map(
      config.sources.reusableAnswers.map((a) => [a.id, a.question]),
    );
    const entered =
      proposal.tool === "type" || proposal.tool === "select"
        ? readBackFilledValue(
            proposal,
            result,
            observedControl,
            valueReadability,
          )
        : value;
    const provenanceLabel = source?.provenanceLabel ?? CHOSEN_ANSWER_SOURCE;
    const answer: ApplyAnswer = {
      value: entered,
      kind: control.questionKind,
      sourceId,
      sourceKind: source?.sourceKind ?? "generated",
      provenanceLabel,
      groundedIn: sanitizeReviewGroundingEntries(
        proposal.groundedIn?.map((entry) =>
          source && entry === sourceId ? provenanceLabel : entry,
        ),
        { answerSource: provenanceLabel, savedAnswersById },
      ),
    };
    return {
      kind: "filled",
      stateNote: writeFacts(
        result,
        canDeferObserve ? undefined : after,
        proposal.ref,
        false,
        factOptions,
      ),
      ...(valueReadability === "opaque" || valueReadability === "unreadable"
        ? { valueReadability }
        : {}),
      filled: {
        ref: control.ref,
        label: questionPrompt(control),
        control: control.kind,
        questionKind: control.questionKind,
        answer,
        at,
      },
      observation: after,
      ...(canDeferObserve ? { observationDeferred: true } : {}),
    };
  }
  let pressNote = "";
  let clickFacts: ApplyWriteResult["clickFacts"] | undefined;
  let openSendPress: OpenSendPress | undefined;
  if (proposal.tool === "wait") await config.hands.wait(proposal.milliseconds);
  else if (proposal.tool === "scroll")
    await config.hands.scroll(proposal.direction);
  else {
    const sendCallId =
      proposal.tool === "click"
        ? deps.openSendForClick?.(observation, proposal.ref)
        : undefined;
    const result =
      proposal.tool === "click"
        ? sendCallId
          ? await config.hands.clickElement(proposal.ref, {
              applicationSend: true,
            })
          : await config.hands.clickElement(proposal.ref)
        : proposal.tool === "follow_link"
          ? await config.hands.followLink(proposal.ref)
          : proposal.tool === "navigate"
            ? proposal.fresh
              ? await config.hands.navigate(proposal.url, { fresh: true })
              : await config.hands.navigate(proposal.url)
            : await config.hands.goBack();
    if (proposal.tool === "click") {
      const written = result as ApplyWriteResult;
      pressNote += ` Result: ${written.ok ? written.observedValue : written.error}.${writeFacts(written, undefined, undefined, false, { query: control?.value, storeContextPart: deps.storeContextPart })}`;
    }
    clickFacts = "clickFacts" in result ? result.clickFacts : undefined;
    if (clickFacts)
      pressNote += ` Press facts (requestsAfterClick lists only requests the harness observed): ${JSON.stringify(clickFacts)}.`;
    if (sendCallId)
      openSendPress = {
        sendCallId,
        requests: clickFacts?.requestsAfterClick ?? [],
      };
    if (!result.ok)
      return {
        ...failed(result.error + pressNote),
        observation: await config.hands.observe(),
        ...(clickFacts ? { clickFacts } : {}),
        ...(openSendPress ? { openSendPress } : {}),
      };
  }
  let after = await config.hands.observe();
  const newest = after.openedTabs.at(-1);
  let tabNote = "";
  if (!after.accountWindow && newest && config.hands.adoptOpenedTab) {
    const adopted = await config.hands.adoptOpenedTab(newest.index);
    after = await config.hands.observe();
    tabNote = adopted.ok
      ? after.accountWindow
        ? ` Opened window kept with its application: ${adopted.url}.`
        : ` Opened tab adopted: ${adopted.url}.`
      : ` Tab adoption failed: ${adopted.error}.`;
  }
  return {
    kind: "moved",
    note: `Completed ${proposal.tool}.${tabNote}${pressNote}`,
    observation: after,
    progress: observation.signature !== after.signature,
    ...(clickFacts ? { clickFacts } : {}),
    ...(openSendPress ? { openSendPress } : {}),
  };
}
