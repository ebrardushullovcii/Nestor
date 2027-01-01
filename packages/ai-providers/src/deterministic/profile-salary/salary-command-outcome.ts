import type {
  ProfileCompensationPreferencePatchFields,
  ProfileCopilotPatchGroup,
} from "@nestor/contracts";
import type { ReviseCandidateProfileInput } from "../../shared";
import { createUniqueId } from "../profile-copilot-helpers";
import { fieldDescriptors } from "../profile-copilot-field-updates";
import { segmentCommandClauses } from "../profile-copilot-field-updates-shared";
import { type SalaryCommand, parseSalaryCommand } from "./salary-command-parse";
import {
  formatAmount,
  formatPeriod,
  summarizeSalaryIntent,
} from "./salary-command-presentation";

/**
 * Answer-bank phrasing ("salary expectations answer") edits stored application
 * answer text, not the structured compensation preference. Routing it here lets
 * every downstream salary path defer to the answer-bank field handler.
 */
export function requestMentionsSalaryAnswerBank(
  normalizedRequest: string,
): boolean {
  return (
    /\bsalary (?:expectations?|expectation)\s+answer\b/.test(
      normalizedRequest,
    ) ||
    /\banswer (?:for|to)(?: my)? salary expectations?\b/.test(normalizedRequest)
  );
}

function resolveCurrencyFields(
  input: ReviseCandidateProfileInput,
  command: Extract<SalaryCommand, { kind: "parsed" }>,
): Pick<
  ProfileCompensationPreferencePatchFields,
  "currency" | "currencyStatus"
> {
  const savedCompensation = input.searchPreferences.compensation;
  const savedCurrencyIsInheritable =
    savedCompensation.currencyStatus === "explicit" &&
    savedCompensation.currency !== null;

  // The user stated a currency: record it as explicit even when it matches the
  // saved one, because this request re-confirms it.
  if (command.currency) {
    return { currency: command.currency, currencyStatus: "explicit" };
  }

  // Nothing stated and an explicit saved currency exists: inherit silently by
  // leaving the currency fields untouched in the staged patch.
  if (savedCurrencyIsInheritable) {
    return {};
  }

  // Nothing stated and nothing trustworthy saved: stage the honest unset pair
  // so review shows that currency still needs clarification.
  if (
    savedCompensation.currency === null &&
    savedCompensation.currencyStatus === "needs_clarification"
  ) {
    return {};
  }

  return { currency: null, currencyStatus: "needs_clarification" };
}

/**
 * Salary-command results feed the shared patch pipeline: a typed patch group,
 * a standalone clarification question (never a mutation), or nothing.
 */
export type SalaryCommandOutcome =
  | { kind: "none" }
  | { kind: "group"; group: ProfileCopilotPatchGroup }
  | { kind: "clarification"; question: string };

function clarification(question: string): SalaryCommandOutcome {
  return { kind: "clarification", question };
}

/**
 * The salary command clause is the segment that contains the salary-family
 * keyword, so later command clauses ("and my email to ...", "and my current
 * location to ...") are never absorbed into amounts or period/currency
 * detection. A request with no salary clause still falls back to the whole
 * request for parse-compatibility with non-segmented phrasing.
 */
function extractSalaryClause(request: string): string {
  const clause = segmentCommandClauses(request, fieldDescriptors).find(
    (candidate) =>
      candidate.family === "salary" && candidate.isAcceptedCommand,
  );

  return clause?.text ?? request;
}

export function buildSalaryCommandOutcome(
  input: ReviseCandidateProfileInput,
): SalaryCommandOutcome {
  const command = parseSalaryCommand(extractSalaryClause(input.request));

  if (command.kind === "not_salary" || command.kind === "answer_bank_text") {
    return { kind: "none" };
  }

  if (command.kind === "ambiguous") {
    return clarification(command.question);
  }

  if (command.kind === "conflict") {
    return clarification(command.question);
  }

  const savedCompensation = input.searchPreferences.compensation;

  if (command.kind === "clear") {
    const savedBound =
      command.target === "minimum"
        ? savedCompensation.minimum
        : savedCompensation.maximum;

    // A bound that is already unset needs no patch: claiming a mutation on a
    // no-op clear would mislead the user and the apply pipeline.
    if (savedBound === null) {
      return { kind: "none" };
    }

    // The contracts require at least one non-null field on a compensation
    // patch, and the kept interval is truthful context for a bound clear.
    return {
      kind: "group",
      group: {
        id: createUniqueId("profile_patch_group"),
        summary:
          command.target === "minimum"
            ? "Clear minimum salary"
            : "Clear expected salary",
        applyMode: "applied",
        operations: [
          {
            operation: "replace_compensation_preferences_fields",
            value:
              command.target === "minimum"
                ? { minimum: null, interval: savedCompensation.interval }
                : { maximum: null, interval: savedCompensation.interval },
          },
        ],
        createdAt: new Date().toISOString(),
      },
    };
  }

  const requestedInterval = command.interval;
  const intervalSwitches =
    requestedInterval !== null &&
    requestedInterval !== savedCompensation.interval;

  // A stated period that differs from the saved one would silently reinterpret
  // whichever bound the user did not restate. Ask instead of mutating.
  if (
    requestedInterval !== null &&
    intervalSwitches &&
    ((command.minimum === null && savedCompensation.minimum !== null) ||
      (command.maximum === null && savedCompensation.maximum !== null))
  ) {
    const keptBound =
      command.minimum === null
        ? savedCompensation.minimum
        : savedCompensation.maximum;

    return clarification(
      `You currently save a bound of ${formatAmount(keptBound ?? 0)} per ${formatPeriod(savedCompensation.interval)}. Switching to ${formatPeriod(requestedInterval)} pay periods would mix periods, so I have not changed anything. Restate both the minimum and the maximum in ${formatPeriod(requestedInterval)} terms.`,
    );
  }

  // Contradictory bounds inside one request are refused outright.
  if (
    command.minimum !== null &&
    command.maximum !== null &&
    command.minimum > command.maximum
  ) {
    return clarification(
      `${formatAmount(command.minimum)} and ${formatAmount(command.maximum)} contradict each other as a minimum and maximum, so I have not changed anything. Tell me which one is the minimum and which one is the maximum.`,
    );
  }

  // Never destroy an existing opposite bound silently: refuse min>max combos
  // against saved state and ask the user to resolve them explicitly.
  if (
    command.maximum !== null &&
    savedCompensation.minimum !== null &&
    !intervalSwitches &&
    command.maximum < savedCompensation.minimum
  ) {
    return clarification(
      `Your saved minimum is ${formatAmount(savedCompensation.minimum)} per ${formatPeriod(savedCompensation.interval)}. ${formatAmount(command.maximum)} is below it, so I have not changed anything. Raise your expected salary above ${formatAmount(savedCompensation.minimum)}, or ask me to change or clear the minimum first.`,
    );
  }

  if (
    command.minimum !== null &&
    savedCompensation.maximum !== null &&
    !intervalSwitches &&
    command.minimum > savedCompensation.maximum
  ) {
    return clarification(
      `Your saved expected salary is ${formatAmount(savedCompensation.maximum)} per ${formatPeriod(savedCompensation.interval)}. ${formatAmount(command.minimum)} is above it, so I have not changed anything. Lower your minimum to ${formatAmount(savedCompensation.maximum)} or less, or raise the expected salary first.`,
    );
  }

  const value: ProfileCompensationPreferencePatchFields = {};

  if (
    command.minimum !== null &&
    command.minimum !== savedCompensation.minimum
  ) {
    value.minimum = command.minimum;
  }

  if (
    command.maximum !== null &&
    command.maximum !== savedCompensation.maximum
  ) {
    value.maximum = command.maximum;
  }

  if (requestedInterval !== null && intervalSwitches) {
    value.interval = requestedInterval;
  }

  Object.assign(value, resolveCurrencyFields(input, command));

  if (Object.keys(value).length === 0) {
    return { kind: "none" };
  }

  const needsCurrencyClarification =
    value.currencyStatus === "needs_clarification";

  return {
    kind: "group",
    group: {
      id: createUniqueId("profile_patch_group"),
      summary: summarizeSalaryIntent(command.intent),
      applyMode: needsCurrencyClarification ? "needs_review" : "applied",
      operations: [
        {
          operation: "replace_compensation_preferences_fields",
          value,
        },
      ],
      createdAt: new Date().toISOString(),
    },
  };
}
