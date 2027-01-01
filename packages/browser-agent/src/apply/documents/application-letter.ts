import type {
  ApplyExecutionOutcome,
  ApplyExecutorDeps,
} from "../actions/execution";
import {
  buildCoverLetterRequest,
  coverLetterDeliveryFor,
  requiredLetterFileType,
} from "./cover-letter";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyAgentConfig, ApplyDocument } from "../types";
import type { ApplyFormControl } from "../../page/page-types";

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
export async function provideApplicationLetter(
  deps: ApplyExecutorDeps,
  control: ApplyFormControl,
): Promise<LetterOutcome> {
  const { config } = deps;
  const letters = config.letters;
  const approvedText = config.sources.approvedLetterText;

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
function applicationLetterRequest(
  config: ApplyAgentConfig,
  control: ApplyFormControl,
): Parameters<NonNullable<ApplyAgentConfig["letters"]>["provide"]>[0] {
  const approvedText = config.sources.approvedLetterText;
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
