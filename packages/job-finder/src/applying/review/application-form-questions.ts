import { createHash } from "node:crypto";
import {
  STEP_HANDOVER_QUESTION_ID,
  UPLOAD_REPAIR_QUESTION_ID,
} from "@nestor/browser-agent";
import {
  normalizeFormQuestionPrompt,
  type RememberFormAnswerInput,
} from "@nestor/contracts";
import { explicitApplicationCountry } from "@nestor/browser-agent";
import {
  inferAdministrativeAreaCountry,
  resolveStatedLocationPlace,
} from "../../shared/location-normalization";
import type {
  ApplicationAttemptQuestion,
  RequestNeedsYouInput,
  CandidateReusableAnswer,
  CandidateAnswerKind,
  SavedOptionFallback,
  CandidateProfile,
} from "@nestor/contracts";

/** A listing hint uses stated geography, never residence or permit countries. */
export function resolveListingCountry(location: string): string | null {
  const parts = resolveStatedLocationPlace(location)
    .split(/[,;|/]/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const countries = new Set(
    parts.flatMap((part) => {
      const area = inferAdministrativeAreaCountry([part]);
      const code = explicitApplicationCountry(area ?? part);
      return code ? [code] : [];
    }),
  );
  return countries.size === 1 ? [...countries][0]! : null;
}

export type FormQuestion = Pick<
  ApplicationAttemptQuestion,
  | "prompt"
  | "kind"
  | "answerControlType"
  | "answerOptions"
  | "inputConstraints"
  | "repeatedAtDifferentStep"
  | "eligibilityCountry"
  | "roleSpecific"
  | "currentFieldBinding"
> &
  Partial<Pick<ApplicationAttemptQuestion, "id" | "profileTarget">>;

const normalize = normalizeFormQuestionPrompt;
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);
const geographic = new Set([
  "work_authorization",
  "visa_sponsorship",
  "relocation",
]);

/** A semantic question and its answer format, scoped to the actual role's place. */
function describeLegacyFormQuestion(
  question: FormQuestion,
  job: { id: number; location: string },
): {
  key: string;
  input: RequestNeedsYouInput["input"];
  options: string[];
  reusePrompt: boolean;
} {
  const options = [
    ...new Set(
      question.answerOptions.map((value) => value.trim()).filter(Boolean),
    ),
  ];
  const { input, yesNo } = describeLegacyQuestionInput(question, options);
  const format =
    input === "choice" || input === "multi_choice"
      ? `${input}:${options.map(normalize).sort().join("|")}`
      : input;
  // A refused upload belongs to this application's page, whichever files
  // it names; every other file question keeps its shared key.
  if (question.id === UPLOAD_REPAIR_QUESTION_ID)
    return {
      key: `question:${digest(`upload repair|job ${job.id}`)}`,
      input: "file",
      options: [],
      reusePrompt: false,
    };
  // A form button handed to the person is that application's own step: two
  // forms waiting on "Save and continue" are two items, each continuing only
  // its own application.
  if (question.id === STEP_HANDOVER_QUESTION_ID)
    return {
      key: `question:${digest(`step handover|job ${job.id}|${normalize(question.prompt)}`)}`,
      input: "text",
      options: [],
      reusePrompt: false,
    };
  const jobSpecific =
    question.roleSpecific ||
    question.kind === "cover_letter" ||
    question.repeatedAtDifferentStep === true ||
    (typeof question.id === "string" && question.id.startsWith("named_"));
  const namedAuthorizationCountry =
    question.kind === "work_authorization" &&
    explicitApplicationCountry(question.prompt) !== null;
  const place = jobSpecific
    ? `job ${job.id}`
    : geographic.has(question.kind) && !namedAuthorizationCountry
      ? normalize(job.location) || `unknown place for job ${job.id}`
      : "";
  return {
    key: `question:${digest(`${normalize(question.prompt)}|${format}|${place}`)}`,
    input,
    options:
      input === "choice" || input === "multi_choice" || yesNo ? options : [],
    reusePrompt:
      input !== "file" &&
      !jobSpecific &&
      (!geographic.has(question.kind) || namedAuthorizationCountry),
  };
}

/** Eligibility answers bind the jurisdiction and structural scope (no keyword regexes or fragile profile hashes). */
export function eligibilityQuestionContext(
  question: FormQuestion,
  job: { id: number; location: string },
  profile?: Pick<CandidateProfile, "workEligibility">,
) {
  const kind: "work_authorization" | "visa_sponsorship" | null =
    question.kind === "work_authorization" ||
    question.kind === "visa_sponsorship"
      ? question.kind
      : question.profileTarget === "workEligibility.requiresVisaSponsorship"
        ? "visa_sponsorship"
        : null;
  if (!kind) return null;
  const country =
    question.eligibilityCountry ??
    explicitApplicationCountry(question.prompt) ??
    resolveListingCountry(job.location);
  const conditional = Boolean(
    question.repeatedAtDifferentStep ||
    (question.roleSpecific ??
      profile?.workEligibility.limitedWorkPermissions?.length),
  );
  return {
    kind,
    country,
    jobId:
      conditional || (!country && !normalize(job.location)) ? job.id : null,
  };
}

export function describeFormQuestion(
  question: FormQuestion,
  job: { id: number; location: string },
  profile?: Pick<CandidateProfile, "workEligibility">,
): ReturnType<typeof describeLegacyFormQuestion> & { country?: string } {
  const legacy = describeLegacyFormQuestion(question, job);
  const eligibility = eligibilityQuestionContext(question, job, profile);
  if (!eligibility) return legacy;
  const { country } = eligibility;
  const context =
    eligibility.jobId !== null
      ? `job ${job.id}|${country ?? "unknown"}`
      : country
        ? `country ${country}`
        : `location ${normalize(job.location)}`;
  return {
    ...legacy,
    ...(country && eligibility.jobId === null ? { country } : {}),
    key: `question:${digest(`${normalize(question.prompt)}|${legacy.input}|${legacy.options.map(normalize).sort().join("|")}|${context}`)}`,
    reusePrompt: false,
  };
}

export { describeSavedFormAnswer } from "./application-form-questions";

export function toKnownFormAnswer(
  input: {
    id: string;
    prompt: string;
    answer: string;
    local: boolean;
    optionFallback?: SavedOptionFallback | null;
    kind?: CandidateAnswerKind;
    roleFamilies?: string[];
    proofEntryIds?: string[];
  },
  question: Pick<FormQuestion, "kind" | "currentFieldBinding">,
  location: string,
  applicationId: number,
): CandidateReusableAnswer {
  const kind = [
    "work_authorization",
    "visa_sponsorship",
    "relocation",
    "travel",
    "notice_period",
    "availability",
    "salary_expectation",
    "self_intro",
    "career_transition",
  ].includes(question.kind)
    ? (question.kind as CandidateReusableAnswer["kind"])
    : "other";
  return {
    id: `${input.local ? "application" : "remembered"}_${input.id}`,
    label: input.prompt,
    question: input.prompt,
    answer: input.answer,
    ...(input.optionFallback ? { optionFallback: input.optionFallback } : {}),
    kind: input.kind && input.kind !== "other" ? input.kind : kind,
    roleFamilies: input.roleFamilies ?? [],
    proofEntryIds: input.proofEntryIds ?? [],
    ...(input.local ||
    question.kind === "cover_letter" ||
    question.kind === "salary_expectation" ||
    geographic.has(question.kind)
      ? {
          applicationScope: {
            resultId: null,
            applicationRecordId:
              input.local ||
              question.kind === "cover_letter" ||
              question.kind === "salary_expectation"
                ? `application_${applicationId}`
                : null,
            location: geographic.has(question.kind) ? location : null,
            ...(input.local && question.currentFieldBinding
              ? { currentFieldBinding: question.currentFieldBinding }
              : {}),
          },
        }
      : {}),
  };
}

function describeLegacyQuestionInput(
  question: FormQuestion,
  options: string[],
) {
  // A Yes/No checkbox group still takes the list of ticked options.
  const yesNo =
    question.answerControlType !== "multi_choice" &&
    options.length === 2 &&
    options.some((v) => /^yes$/iu.test(v)) &&
    options.some((v) => /^no$/iu.test(v));
  const input: RequestNeedsYouInput["input"] =
    yesNo || question.answerControlType === "boolean"
      ? "boolean"
      : question.inputConstraints?.type === "number"
        ? "number"
        : question.answerControlType === "file"
          ? "file"
          : options.length > 0
            ? question.answerControlType === "multi_choice"
              ? "multi_choice"
              : "choice"
            : "text";
  return { input, yesNo };
}

export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 24);

export function describeSavedFormAnswer(
  prompt: string,
  answer: string,
): Pick<RememberFormAnswerInput, "key" | "input" | "options" | "answer"> {
  const input = /^(?:yes|no)$/iu.test(answer)
    ? "boolean"
    : /^[-+]?\d+(?:\.\d+)?$/u.test(answer)
      ? "number"
      : "text";
  return {
    key: `question:${digest(`${normalizeFormQuestionPrompt(prompt)}|${input}|`)}`,
    input,
    options: [],
    answer:
      input === "boolean"
        ? answer.toLowerCase() === "yes"
          ? "Yes"
          : "No"
        : answer,
  };
}
