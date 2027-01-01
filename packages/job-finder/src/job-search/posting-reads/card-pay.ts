/**
 * Pay figures a listing card states, read mechanically so a repeat card can be
 * compared with the salary already saved for its posting. This never decides
 * what a posting pays: it only tells the dedup path whether the card still
 * advertises the same figures, so a changed salary gets a fresh detail read.
 */

interface PayCurrency {
  /** Symbol family (`$` covers USD, CAD, AUD, ...). */
  family: string;
  /** ISO code when the text names one. */
  code: string | null;
}

interface PayAmount {
  value: number;
  currency: PayCurrency | null;
  period: string | null;
}

const CURRENCY_CODES =
  "USD|EUR|GBP|CHF|CAD|AUD|NZD|SGD|HKD|JPY|CNY|INR|SEK|NOK|DKK|PLN|CZK|HUF|RON|BGN|BRL|MXN|ZAR|ILS|AED";

const DOLLAR_CODES = new Set(["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "MXN"]);
const SYMBOL_FAMILY: Record<string, string> = {
  $: "$",
  "€": "EUR",
  "£": "GBP",
  "¥": "¥",
  "₹": "INR",
};
const YEN_CODES = new Set(["JPY", "CNY"]);

const PERIODS: Record<string, string> = {
  year: "year",
  yr: "year",
  annum: "year",
  annual: "year",
  annually: "year",
  yearly: "year",
  pa: "year",
  hour: "hour",
  hr: "hour",
  hourly: "hour",
  month: "month",
  mo: "month",
  monthly: "month",
  week: "week",
  wk: "week",
  weekly: "week",
  day: "day",
  daily: "day",
};

const CUR = String.raw`(?:([$€£¥₹])|\b(${CURRENCY_CODES})\b)`;
const NUM = String.raw`(\d[\d,.]*)(?![\d,.]*\d)(?:[ \t]*([kK]))?(?![a-zA-Z])`;
const NOT_FUNDING = String.raw`(?![ \t]*(?:[mMbB]\b|million\b|billion\b|mn\b|bn\b))`;
const PAY_SPAN_RE = new RegExp(
  String.raw`${CUR}?[ \t]*${NUM}${NOT_FUNDING}` +
    String.raw`(?:[ \t]*(?:[-–—]|\b[tT]o\b)[ \t]*${CUR}?[ \t]*${NUM}${NOT_FUNDING})?` +
    String.raw`(?:[ \t]*\b(${CURRENCY_CODES})\b)?` +
    String.raw`(?:[ \t]*(?:\/|per|an?)[ \t]*(year|yr|annum|hour|hr|month|mo|week|wk|day)\b|[ \t]+(annually|annual|yearly|hourly|monthly|weekly|daily|pa)\b)?`,
  "gu",
);

function currencyOf(symbol?: string, code?: string): PayCurrency | null {
  if (symbol) return { family: SYMBOL_FAMILY[symbol] ?? symbol, code: null };
  if (!code) return null;
  const upper = code.toUpperCase();
  if (DOLLAR_CODES.has(upper)) return { family: "$", code: upper };
  if (YEN_CODES.has(upper)) return { family: "¥", code: upper };
  return { family: upper, code: upper };
}

function resolveSpanCurrency({
  sym1,
  code1,
  sym2,
  code2,
  trailingCode,
}: {
  sym1: string | undefined;
  code1: string | undefined;
  sym2: string | undefined;
  code2: string | undefined;
  trailingCode: string | undefined;
}): PayCurrency | null {
  const leading = currencyOf(sym1, code1) ?? currencyOf(sym2, code2);
  const trailing = currencyOf(undefined, trailingCode);
  if (!leading) return trailing;
  if (!leading.code && trailing && trailing.family === leading.family) {
    return trailing;
  }
  return leading;
}

function parseFigure(raw: string): number | null {
  const trimmed = raw.replace(/[.,]+$/u, "");
  if (!trimmed) return null;
  let value: number;
  if (/^\d{1,3}(?:[.,]\d{3})+$/u.test(trimmed)) {
    value = Number(trimmed.replace(/[.,]/gu, ""));
  } else if (/^\d+[.,]\d{1,2}$/u.test(trimmed)) {
    value = Number(trimmed.replace(",", "."));
  } else {
    value = Number(trimmed.replace(/,/gu, ""));
  }
  return Number.isFinite(value) ? value : null;
}

/** Every pay amount the text states with a currency (symbol or ISO code), a `k` range, or a `k`/period figure. */
export function extractCardPay(text: string): PayAmount[] {
  const amounts: PayAmount[] = [];
  for (const match of text.matchAll(PAY_SPAN_RE)) {
    appendPaySpan(amounts, match);
  }
  return amounts;
}

function appendPaySpan(amounts: PayAmount[], match: RegExpMatchArray) {
  const [
    ,
    sym1,
    code1,
    num1,
    k1,
    sym2,
    code2,
    num2,
    k2,
    trailingCode,
    period1,
    period2,
  ] = match;
  const currency = resolveSpanCurrency({
    sym1,
    code1,
    sym2,
    code2,
    trailingCode,
  });
  const periodWord = (period1 ?? period2)?.toLowerCase();
  const period = periodWord ? (PERIODS[periodWord] ?? null) : null;
  if (!isStatedPaySpan(currency, { num2, k1, k2, period })) return;
  const first = parseFigure(num1 ?? "");
  const second = num2 !== undefined ? parseFigure(num2) : null;
  if (first === null) return;
  // "120-150k" shares the second figure's thousands.
  const firstK =
    k1 !== undefined ||
    (k2 !== undefined && second !== null && first < 1000 && first <= second);
  amounts.push({ value: firstK ? first * 1000 : first, currency, period });
  if (second !== null) {
    const value = k2 !== undefined ? second * 1000 : second;
    amounts.push({ value, currency, period });
  }
}

function currenciesCompatible(
  left: PayCurrency | null,
  right: PayCurrency | null,
): boolean {
  if (!left || !right) return true;
  if (left.family !== right.family) return false;
  return !left.code || !right.code || left.code === right.code;
}

/**
 * True when every figure the card states is one the saved salary already
 * states, in a compatible currency and period. A card that states no figure
 * we can read, or a saved salary without figures, does not match.
 */
export function cardPayMatchesSavedSalary(
  cardText: string | readonly PayAmount[],
  savedSalary: string,
): boolean {
  const card =
    typeof cardText === "string" ? extractCardPay(cardText) : cardText;
  const saved = extractCardPay(savedSalary);
  if (card.length === 0 || saved.length === 0) return false;
  return card.every((amount) =>
    saved.some(
      (stored) =>
        Math.abs(stored.value - amount.value) < 0.005 &&
        currenciesCompatible(stored.currency, amount.currency) &&
        (!stored.period || !amount.period || stored.period === amount.period),
    ),
  );
}

function isStatedPaySpan(
  currency: PayCurrency | null,
  {
    num2,
    k1,
    k2,
    period,
  }: {
    num2: string | undefined;
    k1: string | undefined;
    k2: string | undefined;
    period: PayAmount["period"];
  },
) {
  const isKRange = num2 !== undefined && (k1 !== undefined || k2 !== undefined);
  const isKWithPeriod = k1 !== undefined && period !== null;
  if (!currency && !isKRange && !isKWithPeriod) return false;
  return true;
}
