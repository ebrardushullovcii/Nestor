import { strictEmployerKey } from "./employer-needs-you";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function normalizePromptTokens(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const UNSTATED_COMPANY_NAMES = new Set([
  "company not stated",
  "company not stated on card",
  "unknown",
]);

/**
 * Employer identity key for prompt bleed detection. Uses `strictEmployerKey`
 * when available and falls back to the full normalized company name when
 * suffix-stripping alone would drop a real multi-word employer name like
 * "BE Associates" (whose first word is only 2 characters).
 */
export function promptEmployerKey(company: string): string | null {
  const strict = strictEmployerKey(company);
  if (strict) return strict;
  const normalized = normalizePromptTokens(company);
  if (!normalized || UNSTATED_COMPANY_NAMES.has(normalized)) return null;
  const tokens = normalized.split(" ").filter(Boolean);
  if (tokens.length === 1 && normalized.length < 4) return null;
  if (normalized.length < 4) return null;
  return normalized;
}

/**
 * True when a question prompt explicitly mentions `company` by name.
 * Requires a key of at least 4 characters (or 2+ words) matched on whole-word
 * boundaries so short common words never collide.
 */
function promptNamesEmployer(prompt: string, company: string): boolean {
  const key = promptEmployerKey(company);
  if (!key) return false;
  const tokens = key.split(" ").filter(Boolean);
  if (tokens.length === 1 && key.length < 4) return false;
  const normalizedPrompt = normalizePromptTokens(prompt);
  if (!normalizedPrompt) return false;
  return new RegExp(`(?:^| )${escapeRegExp(key)}(?: |$)`, "u").test(
    normalizedPrompt,
  );
}

export function namedEmployersInPrompt(
  prompt: string,
  companies: readonly string[],
): { keys: Set<string>; companies: string[] } {
  const keys = new Set<string>();
  const matched: string[] = [];
  for (const company of companies) {
    const trimmed = company.trim();
    if (!trimmed || !promptNamesEmployer(prompt, trimmed)) continue;
    const key = promptEmployerKey(trimmed);
    if (key) keys.add(key);
    if (!matched.includes(trimmed)) matched.push(trimmed);
  }
  return { keys, companies: matched };
}

function generalizeEmployerNamedPrompt(
  prompt: string,
  leakedCompanies: readonly string[],
  replacement: string,
): string {
  let result = prompt;
  for (const company of leakedCompanies) {
    const trimmed = company.trim();
    if (!trimmed) continue;
    const rawExact = escapeRegExp(trimmed);
    const strict = promptEmployerKey(trimmed);
    const strictPattern = strict
      ? strict.split(" ").filter(Boolean).map(escapeRegExp).join("[\\s.,&/-]+")
      : null;
    const candidates = [
      rawExact,
      ...(strictPattern && strictPattern !== rawExact ? [strictPattern] : []),
    ];
    for (const candidate of candidates) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${candidate})(?:'s|’s)?(?![\\p{L}\\p{N}])`,
        "giu",
      );
      result = result.replace(pattern, (match) => {
        const possessive = /(?:'s|’s)$/iu.test(match);
        if (!possessive) return replacement;
        return replacement === "these employers"
          ? "these employers'"
          : `${replacement}'s`;
      });
    }
  }
  return result;
}

/**
 * Ensures a prompt displayed for `targetCompanies` never leaks another
 * employer's name from `linkedCompanies`. Prefers an employer-neutral field
 * prompt when available, otherwise generalizes the leaked employer name.
 */
export function sanitizePromptForCompanies(
  prompt: string,
  linkedCompanies: readonly string[],
  targetCompanies: readonly string[],
  fallbackPrompts: readonly (string | null | undefined)[] = [],
): string {
  if (!linkedCompanies.length) return prompt;
  const targetKeys = new Set(
    targetCompanies
      .map((company) => promptEmployerKey(company))
      .filter((key): key is string => Boolean(key)),
  );
  const leaked = linkedCompanies.filter((company) => {
    if (!promptNamesEmployer(prompt, company)) return false;
    const key = promptEmployerKey(company);
    if (!key) return false;
    return !(targetKeys.size === 1 && targetKeys.has(key));
  });
  if (leaked.length === 0) return prompt;
  const allKnownCompanies = [
    ...new Set([...linkedCompanies, ...targetCompanies]),
  ];
  for (const candidate of fallbackPrompts) {
    const trimmed = candidate?.trim();
    if (!trimmed) continue;
    const candidateLeaks = allKnownCompanies.some((company) => {
      if (!promptNamesEmployer(trimmed, company)) return false;
      const key = promptEmployerKey(company);
      return !(key && targetKeys.size === 1 && targetKeys.has(key));
    });
    if (!candidateLeaks) return trimmed;
  }
  return generalizeEmployerNamedPrompt(
    prompt,
    leaked,
    targetKeys.size > 1 ? "these employers" : "this employer",
  );
}
