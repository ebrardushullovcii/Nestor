import {
  rememberVerificationSecret,
  verificationHistoryIsPrivate,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import {
  sanitizeReviewGroundingEntries,
  type ApplyControlValueReadability,
  type ApplyWriteResult,
} from "@nestor/contracts";
import { provideApplicationLetter } from "../documents/application-letter";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyAnswer, ApplyDocument, ApplyProposal } from "../types";
import { citedStoredSource } from "../answers/cited-source";
import {
  pickerRunOptions,
  refused,
  type ActionStep,
  type ApplyExecutionOutcome,
} from "./execution";
import { uploadToElement, uploadToField } from "./upload-document";
import {
  failedWriteText,
  readBackFilledValue,
  writeFacts,
} from "./write-facts";
import type { ApplyFormControl } from "../../page/page-types";

type WriteProposal = Extract<
  ApplyProposal,
  { tool: "type" | "select" | "set_checkbox" }
>;
type UploadProposal = Extract<ApplyProposal, { tool: "upload" }>;
type WriteSucceeded = Extract<ApplyWriteResult, { ok: true }>;

/** The record's phrase for a value the model entered without a stored source. */
const CHOSEN_ANSWER_SOURCE = "chosen for this application";

/** Types, chooses, ticks or uploads, and reports what the field holds afterwards. */
export async function writeControl(
  step: ActionStep,
  proposal: WriteProposal | UploadProposal,
  control: ApplyFormControl | undefined,
): Promise<ApplyExecutionOutcome> {
  // A ref can name a live control exposed as a clickable (for example a
  // closed-root checkbox). Its browser result decides whether the call works.
  if (!control) {
    return proposal.tool === "upload"
      ? uploadToElement(step, proposal)
      : writeToElement(step, proposal);
  }
  if (control.credentialRole === "password") {
    return refused(
      step,
      "Use the vault for saved secrets. A missing secret must be entered on the open page; never include it in a model tool call.",
    );
  }
  let value =
    proposal.tool === "upload" ? "" : proposedValue(proposal, control);
  let document: ApplyDocument | undefined;
  if (asksForLetter(proposal)) {
    const produced = await provideApplicationLetter(step.deps, control);
    if (produced.kind !== "ok") return produced.outcome;
    const { text, groundedIn } = produced.letter;
    value = text;
    document = produced.letter.document
      ? { ...produced.letter.document, reviewText: { text, groundedIn } }
      : undefined;
  }
  return proposal.tool === "upload"
    ? uploadToField(step, proposal, control, document)
    : writeToField(step, proposal, control, value);
}

function proposedValue(
  proposal: WriteProposal,
  control: ApplyFormControl,
): string {
  if (proposal.tool === "type") return proposal.text;
  if (proposal.tool === "select") return proposal.option;
  if (control.kind === "radio") return control.label || control.value;
  return proposal.checked ? "Yes" : "No";
}

function asksForLetter(proposal: WriteProposal | UploadProposal): boolean {
  if (proposal.tool === "type") return proposal.text === "letter";
  return (
    proposal.tool === "upload" &&
    (proposal.documentId === "letter" ||
      proposal.documentId === "approved_application_letter")
  );
}

function performWrite(
  step: ActionStep,
  proposal: WriteProposal,
  value: string,
): Promise<ApplyWriteResult> {
  const { hands, signal } = step.config;
  if (proposal.tool === "type") return hands.fillText(proposal.ref, value);
  if (proposal.tool === "set_checkbox") {
    return hands.setToggle(proposal.ref, proposal.checked);
  }
  if (!hands.selectOption) return hands.chooseOption(proposal.ref, value);
  const options =
    signal || step.deps.onProgress ? pickerRunOptions(step) : undefined;
  return hands.selectOption(proposal.ref, value, options);
}

/** Writes to an element the page does not list as a field. */
async function writeToElement(
  step: ActionStep,
  proposal: WriteProposal,
): Promise<ApplyExecutionOutcome> {
  const { config, deps, observation } = step;
  const query =
    proposal.tool === "type"
      ? proposal.text
      : proposal.tool === "select"
        ? proposal.option
        : undefined;
  config.signal?.throwIfAborted();
  const result = await performWrite(step, proposal, query ?? "");
  const after = await config.hands.observe();
  const factOptions = { query, storeContextPart: deps.storeContextPart };
  if (!result.ok) {
    return refused(
      step,
      failedWriteText(result, after, proposal.ref, factOptions),
      { observation: after },
    );
  }
  deps.guardState.hasWritten = true;
  return {
    kind: "moved",
    note: `Completed ${proposal.tool}: ${result.observedValue}.${writeFacts(result, after, proposal.ref, false, factOptions)}`,
    observation: after,
    progress: observation.signature !== after.signature,
  };
}

async function writeToField(
  step: ActionStep,
  proposal: WriteProposal,
  control: ApplyFormControl,
  value: string,
): Promise<ApplyExecutionOutcome> {
  const { config, deps, observation } = step;
  config.signal?.throwIfAborted();
  const isVerificationInput =
    control.credentialRole === "one_time_code" ||
    control.verificationCodeBox === true ||
    (proposal.tool === "type" &&
      verificationHistoryIsPrivate() &&
      wasObservedInPrivateMailbox(value));
  if (isVerificationInput) rememberVerificationSecret(value, proposal.ref);
  const result = await performWrite(step, proposal, value);
  const deferred =
    !isVerificationInput && canReadLater(step, proposal, control, result);
  const after = deferred ? observation : await config.hands.observe();
  const factOptions = {
    query: proposal.tool === "set_checkbox" ? undefined : value,
    storeContextPart: deps.storeContextPart,
  };
  if (!result.ok) {
    const reason = isVerificationInput
      ? "The verification input did not accept the write." +
        writeFacts(result, after, proposal.ref, true, factOptions)
      : failedWriteText(result, after, proposal.ref, factOptions);
    return refused(step, reason, { observation: after });
  }
  const shown = deferred
    ? undefined
    : after.controls.find((entry) => entry.ref === proposal.ref);
  if (proposal.tool === "select" && !selectionWasKept(result, shown)) {
    return refused(
      step,
      `The picker did not keep "${proposal.option}" selected.` +
        writeFacts(result, after, proposal.ref, false, factOptions),
      { observation: after },
    );
  }
  deps.guardState.hasWritten = true;
  if (isVerificationInput) {
    return {
      kind: "moved",
      note: "Entered the emailed verification code (value omitted).",
      observation: after,
      progress: true,
    };
  }
  deps.guardState.lastFieldLabel = questionPrompt(control);
  if (!deferred && !shown && searchTextOnly(proposal, control, result)) {
    return {
      kind: "moved",
      note: "Entered search text. The picker changed before a selection could be read back.",
      observation: after,
      progress: true,
    };
  }
  const valueReadability = shown
    ? shown.valueReadability
    : result.controlState?.valueReadability;
  return {
    kind: "filled",
    stateNote: writeFacts(
      result,
      deferred ? undefined : after,
      proposal.ref,
      false,
      factOptions,
    ),
    ...(valueReadability && isUnreadable(valueReadability)
      ? { valueReadability }
      : {}),
    filled: {
      ref: control.ref,
      label: questionPrompt(control),
      control: control.kind,
      questionKind: control.questionKind,
      answer: recordedAnswer(
        step,
        proposal,
        control,
        enteredValue(proposal, control, { value, result, shown }),
      ),
      at: step.at,
    },
    observation: after,
    ...(deferred ? { observationDeferred: true } : {}),
  };
}

const isUnreadable = (
  readability: ApplyControlValueReadability | undefined,
): boolean => readability === "opaque" || readability === "unreadable";

const namesAny = (items: readonly string[] | undefined): boolean =>
  Boolean(items?.some((item) => item.trim()));

/** Whether the page can be read once after a whole batch instead of after this write. */
function canReadLater(
  { deps }: ActionStep,
  proposal: WriteProposal,
  control: ApplyFormControl,
  result: ApplyWriteResult,
): boolean {
  if (!deps.deferObserve || !result.ok) return false;
  const state = result.controlState;
  if (state?.present === false || control.nativePhoneCountry !== undefined) {
    return false;
  }
  if (proposal.tool === "type") {
    return !(
      control.kind === "combobox" ||
      control.selectedItems !== undefined ||
      result.optionList !== undefined ||
      state?.selectedItems !== undefined
    );
  }
  return (
    proposal.tool !== "select" ||
    !state ||
    isUnreadable(state.valueReadability) ||
    namesAny(state.selectedOptions) ||
    namesAny(state.selectedItems) ||
    Boolean(state.value?.trim())
  );
}

function selectionWasKept(
  { controlState: state }: WriteSucceeded,
  shown: ApplyFormControl | undefined,
): boolean {
  if (shown) {
    return (
      shown.answered ||
      isUnreadable(shown.valueReadability) ||
      (state === undefined && shown.selectedItems === undefined)
    );
  }
  if (state?.present === false) return false;
  return (
    state?.value !== "" ||
    namesAny(state.selectedOptions) ||
    namesAny(state.selectedItems) ||
    isUnreadable(state.valueReadability)
  );
}

/**
 * A redraw can remove the editor before either read. The keystrokes
 * alone cannot tell us which item, if any, the picker kept.
 */
function searchTextOnly(
  proposal: WriteProposal,
  control: ApplyFormControl,
  { controlState: state }: WriteSucceeded,
): boolean {
  return (
    proposal.tool === "type" &&
    Boolean(proposal.text.trim()) &&
    (control.selectedItems !== undefined ||
      state?.selectedItems !== undefined) &&
    !state?.selectedItems?.length &&
    !state?.selectedOptions?.length
  );
}

/** What the field holds now, in the words the review shows. */
function enteredValue(
  proposal: WriteProposal,
  control: ApplyFormControl,
  written: {
    value: string;
    result: WriteSucceeded;
    shown: ApplyFormControl | undefined;
  },
): string {
  const { value, result, shown } = written;
  const state = shown ?? result.controlState;
  if (proposal.tool !== "set_checkbox") {
    const readability = state?.valueReadability;
    return readBackFilledValue(proposal, result, shown, readability);
  }
  if (state?.checked === undefined) return value;
  if (control.kind === "radio") {
    return state.checked ? control.label || control.value : "";
  }
  return state.checked ? "Yes" : "No";
}

/** The answer as the review keeps it, with the source the model named. */
function recordedAnswer(
  { config }: ActionStep,
  proposal: WriteProposal,
  control: ApplyFormControl,
  value: string,
): ApplyAnswer {
  // A field may cite a single stored ID in groundedIn instead of the
  // dedicated argument. Resolve only a complete ID supplied to the model.
  // A list of several sources has no implicit primary source.
  const reference =
    proposal.groundedIn?.length === 1 ? proposal.groundedIn[0] : undefined;
  const citedId = proposal.storedFactId ?? reference;
  const source = citedId ? citedStoredSource(config, citedId) : null;
  const sourceId =
    proposal.storedFactId ??
    (source && reference ? reference : `chosen.${control.ref}`);
  const provenanceLabel = source?.provenanceLabel ?? CHOSEN_ANSWER_SOURCE;
  return {
    value,
    kind: control.questionKind,
    sourceId,
    sourceKind: source?.sourceKind ?? "generated",
    provenanceLabel,
    groundedIn: sanitizeReviewGroundingEntries(
      proposal.groundedIn?.map((entry) =>
        source && entry === sourceId ? provenanceLabel : entry,
      ),
      {
        answerSource: provenanceLabel,
        savedAnswersById: new Map(
          config.sources.reusableAnswers.map((a) => [a.id, a.question]),
        ),
      },
    ),
  };
}
