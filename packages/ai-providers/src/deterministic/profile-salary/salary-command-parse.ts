import type {
  CompensationCurrencyStatus,
  CompensationInterval,
} from "@nestor/contracts";
import { normalizeFactText } from "../profile-edit-assistance/profile-edit-review";
import {
  buildAmbiguityQuestion,
  type ParsedSalaryAmounts,
} from "./salary-command-presentation";

/**
 * Amounts below this floor carry no reliable pay period on their own ("2k"
 * could be monthly or yearly), so the copilot asks for the period instead of
 * staging a misleading yearly value. Amounts at or above the floor are treated
 * as plausible annual figures when no period is stated.
 */
const SALARY_PERIOD_AMBIGUITY_FLOOR = 10_000;

export type SalaryCommand =
  | { kind: "not_salary" }
  | { kind: "answer_bank_text" }
  | { kind: "clear"; target: "minimum" | "maximum" }
  | { kind: "ambiguous"; question: string }
  | { kind: "conflict"; question: string }
  | ({
      kind: "parsed";
      currency: string | null;
      currencyStatus: CompensationCurrencyStatus;
      interval: CompensationInterval | null;
    } & ParsedSalaryAmounts);

interface SalaryToken {
  amount: number;
  start: number;
  end: number;
}

function parseAmountToken(
  rawValue: string,
  scaleSuffix: string | undefined,
): number | null {
  const parsed = Number.parseFloat(rawValue.replaceAll(",", ""));

  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }

  const scaled =
    parsed *
    (scaleSuffix === "k" ? 1_000 : scaleSuffix === "m" ? 1_000_000 : 1);

  return Number.isInteger(scaled) ? scaled : Math.round(scaled);
}

function extractSalaryTokens(text: string): SalaryToken[] {
  return [...text.matchAll(/(?:US\$|[$€£])?\s*(\d[\d,.]*)\s*(k|m)?\b/gi)]
    .map((match) => {
      const amount = parseAmountToken(match[1] ?? "", match[2]?.toLowerCase());

      return amount === null
        ? null
        : {
            amount,
            start: match.index ?? 0,
            end: (match.index ?? 0) + match[0].length,
          };
    })
    .filter((token): token is SalaryToken => token !== null);
}

/**
 * Shared pay-period detector for salary commands. Only an explicitly stated
 * pay period counts; callers must never assume one. Duration phrases such as
 * "3-month contract" or "6-month notice" are never pay periods.
 */
export function detectSalaryInterval(
  request: string,
): CompensationInterval | null {
  // A month mention right after a number ("3-month", "6 month") describes a
  // duration, not a pay period; "per month", "a month" and "monthly" do.
  if (
    /(?<![\d-])(?<!\d\s)\b(?:per\s+|a\s+|each\s+)?(?:month|monthly)\b/i.test(
      request,
    )
  ) {
    return "month";
  }
  if (
    /\b(?:per\s+|a\s+|\/\s*)?(?:year|yearly|annual(?:ly)?|annum|\/?yrs?)\b/i.test(
      request,
    )
  ) {
    return "year";
  }
  if (/\b(?:per\s+|a\s+|\/\s*)?(?:week|weekly)\b/i.test(request)) {
    return "week";
  }
  if (/\b(?:per\s+|a\s+|\/\s*)?(?:day|daily)\b/i.test(request)) {
    return "day";
  }
  if (/\b(?:per\s+|an\s+|\/\s*)?(?:hour|hourly|\/?hrs?)\b/i.test(request)) {
    return "hour";
  }

  return null;
}

/**
 * Shared currency detector for salary commands. Symbols map to their common
 * ISO codes, and only currencies explicitly stated in the text are returned.
 */
export function detectSalaryCurrency(request: string): string | null {
  const isoCode = request.match(/\b(USD|EUR|GBP|CAD|AUD|NZD|CHF)\b/i)?.[1];

  if (isoCode) {
    return isoCode.toUpperCase();
  }

  if (/US\$|\$/.test(request)) return "USD";
  if (request.includes("€")) return "EUR";
  if (request.includes("£")) return "GBP";
  if (/\beuros?\b/i.test(request)) return "EUR";
  if (/\b(?:us\s+)?dollars?\b/i.test(request)) return "USD";
  if (/\b(?:british\s+)?pounds?\b/i.test(request)) return "GBP";
  if (/\bswiss\s+francs?\b/i.test(request)) return "CHF";

  return null;
}

function extractMinimumIntent(
  normalizedRequest: string,
): { amount: number; start: number; end: number } | null {
  // The tight anchor keeps unrelated numbers ("7 years of experience") out of
  // compensation parsing.
  const match = normalizedRequest.match(
    /\b(?:minimum|min|floor)\b(?:\s+(?:salary|compensation|pay|expectation))?(?:\s+(?:is|should\s+be|to(?:\s+be)?|of|at|be))?\s*(?:US\$|[$€£])?\s*([\d,.]+)\s*(k|m)?\b/,
  );

  if (!match || match.index === undefined) {
    return null;
  }

  const amount = parseAmountToken(match[1] ?? "", match[2]?.toLowerCase());

  if (amount === null) {
    return null;
  }

  return { amount, start: match.index, end: match.index + match[0].length };
}

function parseSalaryAmounts(
  normalizedRequest: string,
): ParsedSalaryAmounts | null {
  const conversationalRange = normalizedRequest.match(
    /\b(?:might\s+)?consider\s+(?:US\$|[$€£])?\s*([\d,.]+)\s*(k|m)?(?:\s+(?:per|a|each)\s+(?:hour|day|week|month|year))?\s*,?\s*(?:but\s+)?(?:really\s+)?(?:i\s+)?(?:want|target|expect)\s+(?:US\$|[$€£])?\s*([\d,.]+)\s*(k|m)?\b/,
  );
  if (conversationalRange) {
    const sharedScale =
      conversationalRange[2]?.toLowerCase() ??
      conversationalRange[4]?.toLowerCase();
    const acceptable = parseAmountToken(
      conversationalRange[1] ?? "",
      sharedScale,
    );
    const target = parseAmountToken(
      conversationalRange[3] ?? "",
      conversationalRange[4]?.toLowerCase() ?? sharedScale,
    );
    if (acceptable !== null && target !== null) {
      return {
        intent: "range",
        minimum: acceptable,
        maximum: target,
      };
    }
  }

  if (
    !/\b(salary|compensation|pay|wage|expect(?:ed|ing|ations?)?|minimum|min|maximum|max|target|range|floor)\b/.test(
      normalizedRequest,
    )
  ) {
    return null;
  }

  const minimumIntent = extractMinimumIntent(normalizedRequest);

  // Target intent slices from the last expectation-style marker so numbers
  // earlier in a combined request stay out of compensation parsing.
  const targetMarkers = [
    ...normalizedRequest.matchAll(
      /\b(?:expected|expecting|expectations?|target|maximum|max|top|cap|salary|compensation|pay)\b/g,
    ),
  ];
  const lastTargetMarker = targetMarkers.at(-1);
  const targetSlice =
    lastTargetMarker && lastTargetMarker.index !== undefined
      ? normalizedRequest.slice(lastTargetMarker.index)
      : "";
  const targetSliceOffset =
    lastTargetMarker && lastTargetMarker.index !== undefined
      ? lastTargetMarker.index
      : 0;

  const rangeMatch = targetSlice.match(
    /(?:US\$|[$€£])?\s*([\d,.]+)\s*(k|m)?\s*(?:-|–|—|to)\s*(?:US\$|[$€£])?\s*([\d,.]+)\s*(k|m)?/,
  );

  if (rangeMatch) {
    const sharedScale =
      rangeMatch[2]?.toLowerCase() ?? rangeMatch[4]?.toLowerCase();
    const first = parseAmountToken(rangeMatch[1] ?? "", sharedScale);
    const second = parseAmountToken(
      rangeMatch[3] ?? "",
      rangeMatch[4]?.toLowerCase() ?? rangeMatch[2]?.toLowerCase(),
    );

    if (first !== null && second !== null) {
      return {
        intent: "range",
        minimum: Math.min(first, second),
        maximum: Math.max(first, second),
      };
    }
  }

  const targetIntent = extractSalaryTokens(targetSlice)
    .map((token) => ({
      ...token,
      start: token.start + targetSliceOffset,
      end: token.end + targetSliceOffset,
    }))
    .filter(
      (token) =>
        token.amount !== minimumIntent?.amount ||
        token.end <= minimumIntent.start ||
        token.start >= minimumIntent.end,
    );
  const maximumIntent = targetIntent.at(-1)?.amount ?? null;

  if (minimumIntent && maximumIntent === null) {
    return { intent: "minimum", minimum: minimumIntent.amount, maximum: null };
  }

  if (minimumIntent && maximumIntent !== null) {
    if (minimumIntent.amount === maximumIntent) {
      return {
        intent: "minimum",
        minimum: minimumIntent.amount,
        maximum: null,
      };
    }

    return {
      intent: "range",
      minimum: Math.min(minimumIntent.amount, maximumIntent),
      maximum: Math.max(minimumIntent.amount, maximumIntent),
    };
  }

  if (maximumIntent !== null) {
    return { intent: "maximum", minimum: null, maximum: maximumIntent };
  }

  return null;
}

function parseClearTarget(
  normalizedRequest: string,
): "minimum" | "maximum" | null {
  if (!/\b(clear|remove|delete|reset|erase|drop)\b/.test(normalizedRequest)) {
    return null;
  }

  if (extractSalaryTokens(normalizedRequest).length > 0) {
    return null;
  }

  if (/\b(minimum|min|floor)\b/.test(normalizedRequest)) {
    return "minimum";
  }

  if (
    /\b(expected|expecting|expectations?|target|maximum|max|top|cap|salary|compensation)\b/.test(
      normalizedRequest,
    )
  ) {
    return "maximum";
  }

  return null;
}

export function parseSalaryCommand(request: string): SalaryCommand {
  const normalizedRequest = normalizeFactText(request);

  if (!normalizedRequest) {
    return { kind: "not_salary" };
  }

  if (requestMentionsSalaryAnswerBank(normalizedRequest)) {
    return { kind: "answer_bank_text" };
  }

  const clearTarget = parseClearTarget(normalizedRequest);

  if (clearTarget) {
    return { kind: "clear", target: clearTarget };
  }

  const amounts = parseSalaryAmounts(normalizedRequest);

  if (!amounts) {
    return { kind: "not_salary" };
  }

  const statedAmounts = [amounts.minimum, amounts.maximum].filter(
    (amount): amount is number => amount !== null,
  );
  const currency = detectSalaryCurrency(request);
  const interval = detectSalaryInterval(request);

  if (
    interval === null &&
    Math.max(...statedAmounts) < SALARY_PERIOD_AMBIGUITY_FLOOR
  ) {
    return {
      kind: "ambiguous",
      question: buildAmbiguityQuestion(statedAmounts, currency !== null),
    };
  }

  return {
    kind: "parsed",
    ...amounts,
    currency,
    currencyStatus: currency ? "explicit" : "needs_clarification",
    interval,
  };
}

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
