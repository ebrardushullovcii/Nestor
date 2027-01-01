import type { CompensationInterval } from "@nestor/contracts";

const intervalAdjectiveByInterval: Record<CompensationInterval, string> = {
  hour: "hourly",
  day: "daily",
  week: "weekly",
  month: "monthly",
  year: "yearly",
};

export function formatAmount(amount: number): string {
  return amount.toLocaleString("en-US");
}

export function formatPeriod(interval: CompensationInterval): string {
  return intervalAdjectiveByInterval[interval];
}

export function buildAmbiguityQuestion(
  amounts: number[],
  currencyKnown: boolean,
): string {
  const formatted = [...new Set(amounts)]
    .map((amount) => formatAmount(amount))
    .join(" and ");
  const currencyNote = currencyKnown
    ? ""
    : " Also tell me the three-letter currency code, such as USD or EUR, because no explicit currency is saved yet.";

  return `I understood ${formatted}, but not the pay period. Tell me the period (hourly, daily, weekly, monthly, or yearly) and I will save it exactly.${currencyNote} I have not changed your compensation preferences.`;
}

export function summarizeSalaryIntent(
  intent: ParsedSalaryAmounts["intent"],
): string {
  if (intent === "range") {
    return "Update minimum and expected salary";
  }

  return intent === "minimum"
    ? "Update minimum salary"
    : "Update expected salary";
}

export interface ParsedSalaryAmounts {
  intent: "minimum" | "maximum" | "range";
  minimum: number | null;
  maximum: number | null;
}
