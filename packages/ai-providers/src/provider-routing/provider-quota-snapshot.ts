import type { AiProviderQuotaSnapshot } from "@nestor/contracts";

function parseNonNegativeFloat(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function parseNonNegativeInt(value: unknown): number | null {
  const num = parseNonNegativeFloat(value);
  return num === null ? null : Math.round(num);
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatCompactUsd(amount: number): string {
  if (amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function extractProviderQuotaSnapshot(
  parsedBody: unknown,
  headers: Headers,
): AiProviderQuotaSnapshot | null {
  const body = asObject(parsedBody);
  const usage = asObject(body?.usage);
  const opencode = asObject(usage?.opencode);
  const allowanceObj = asObject(opencode?.allowance);

  const billingSource =
    typeof opencode?.billing_source === "string" &&
    opencode.billing_source.trim()
      ? opencode.billing_source.trim()
      : null;

  const remainingUsd =
    parseNonNegativeFloat(opencode?.remaining_allowance) ??
    parseNonNegativeFloat(opencode?.allowance_remaining) ??
    parseNonNegativeFloat(opencode?.remaining_usd) ??
    parseNonNegativeFloat(allowanceObj?.remaining) ??
    parseNonNegativeFloat(allowanceObj?.remaining_usd) ??
    parseNonNegativeFloat(headers.get("x-opencode-allowance-remaining")) ??
    parseNonNegativeFloat(headers.get("x-credit-remaining")) ??
    null;

  const limitUsd =
    parseNonNegativeFloat(opencode?.allowance_limit) ??
    parseNonNegativeFloat(opencode?.limit_usd) ??
    parseNonNegativeFloat(allowanceObj?.limit) ??
    parseNonNegativeFloat(allowanceObj?.limit_usd) ??
    parseNonNegativeFloat(headers.get("x-opencode-allowance-limit")) ??
    null;

  const usedUsd =
    parseNonNegativeFloat(opencode?.allowance_used) ??
    parseNonNegativeFloat(opencode?.used_usd) ??
    parseNonNegativeFloat(allowanceObj?.used) ??
    parseNonNegativeFloat(allowanceObj?.used_usd) ??
    null;

  const requestAllowanceUsd =
    parseNonNegativeFloat(opencode?.allowance) ??
    parseNonNegativeFloat(opencode?.list_cost) ??
    parseNonNegativeFloat(usage?.cost) ??
    null;

  const rateLimitRemainingRequests = parseNonNegativeInt(
    headers.get("x-ratelimit-remaining-requests"),
  );
  const rateLimitLimitRequests = parseNonNegativeInt(
    headers.get("x-ratelimit-limit-requests"),
  );
  const rateLimitRemainingTokens = parseNonNegativeInt(
    headers.get("x-ratelimit-remaining-tokens"),
  );
  const rateLimitLimitTokens = parseNonNegativeInt(
    headers.get("x-ratelimit-limit-tokens"),
  );

  const hasAnySignal =
    billingSource !== null ||
    remainingUsd !== null ||
    limitUsd !== null ||
    usedUsd !== null ||
    requestAllowanceUsd !== null ||
    rateLimitRemainingRequests !== null ||
    rateLimitRemainingTokens !== null;

  if (!hasAnySignal) return null;

  const parts: string[] = [];
  if (billingSource) {
    parts.push(`Plan: ${billingSource}`);
  }
  if (remainingUsd !== null && limitUsd !== null) {
    parts.push(
      `${formatCompactUsd(remainingUsd)} remaining of ${formatCompactUsd(limitUsd)}`,
    );
  } else if (remainingUsd !== null) {
    parts.push(`${formatCompactUsd(remainingUsd)} remaining`);
  } else if (usedUsd !== null && limitUsd !== null) {
    parts.push(
      `${formatCompactUsd(Math.max(0, limitUsd - usedUsd))} remaining of ${formatCompactUsd(limitUsd)}`,
    );
  } else if (requestAllowanceUsd !== null) {
    parts.push(`Probe cost: ${formatCompactUsd(requestAllowanceUsd)}`);
  }
  if (
    rateLimitRemainingRequests !== null &&
    rateLimitLimitRequests !== null
  ) {
    parts.push(
      `${rateLimitRemainingRequests.toLocaleString()}/${rateLimitLimitRequests.toLocaleString()} req/min left`,
    );
  }
  if (rateLimitRemainingTokens !== null && rateLimitLimitTokens !== null) {
    parts.push(
      `${Math.round(rateLimitRemainingTokens / 1_000).toLocaleString()}k/${Math.round(rateLimitLimitTokens / 1_000).toLocaleString()}k tok/min left`,
    );
  }

  return {
    billingSource,
    remainingUsd,
    limitUsd,
    usedUsd,
    requestAllowanceUsd,
    rateLimitRemainingRequests,
    rateLimitLimitRequests,
    rateLimitRemainingTokens,
    rateLimitLimitTokens,
    summary: parts.length > 0 ? parts.join(" · ") : null,
    observedAt: new Date().toISOString(),
  };
}
