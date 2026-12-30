import type { AiProviderQuotaSnapshot } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";

import { formatUsd, formatTokens } from "./ai-usage-format";
function resolveProviderRemaining(quota: AiProviderQuotaSnapshot): {
  remainingUsd: number | null;
  limitUsd: number | null;
} {
  if (quota.remainingUsd !== null) {
    return { remainingUsd: quota.remainingUsd, limitUsd: quota.limitUsd };
  }
  if (quota.usedUsd !== null && quota.limitUsd !== null) {
    return {
      remainingUsd: Math.max(0, quota.limitUsd - quota.usedUsd),
      limitUsd: quota.limitUsd,
    };
  }
  return { remainingUsd: null, limitUsd: quota.limitUsd };
}

export function AiProviderQuota({
  providerQuota,
  activeProviderLabel,
  testingConnection,
  onCheckLiveQuota,
  billingUrl,
}: {
  providerQuota: AiProviderQuotaSnapshot | null | undefined;
  activeProviderLabel: string | undefined;
  testingConnection: boolean;
  onCheckLiveQuota: (() => void) | undefined;
  billingUrl: string | null | undefined;
}) {
  const providerRemaining = providerQuota
    ? resolveProviderRemaining(providerQuota)
    : { remainingUsd: null, limitUsd: null };

  return (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-(--radius-small) border border-(--surface-panel-border) px-3 py-2.5"
      data-testid="ai-provider-quota"
    >
      <div className="grid min-w-0 gap-0.5">
        <span className="text-xs font-medium text-foreground">
          Provider-reported allowance &amp; rate limits
          {activeProviderLabel ? ` (${activeProviderLabel})` : ""}
        </span>
        {providerQuota ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-foreground-soft">
            {providerRemaining.remainingUsd !== null ? (
              <strong className="font-semibold text-foreground">
                {providerRemaining.limitUsd !== null
                  ? `${formatUsd(providerRemaining.remainingUsd)} remaining of ${formatUsd(providerRemaining.limitUsd)}`
                  : `${formatUsd(providerRemaining.remainingUsd)} remaining`}
              </strong>
            ) : null}
            {providerQuota.billingSource ? (
              <span>Plan: {providerQuota.billingSource}</span>
            ) : null}
            {providerQuota.requestAllowanceUsd !== null ? (
              <span>
                Last probe cost: {formatUsd(providerQuota.requestAllowanceUsd)}
              </span>
            ) : null}
            {providerQuota.rateLimitRemainingRequests !== null &&
            providerQuota.rateLimitLimitRequests !== null ? (
              <span>
                {providerQuota.rateLimitRemainingRequests.toLocaleString()}/
                {providerQuota.rateLimitLimitRequests.toLocaleString()} req/min
                left
              </span>
            ) : null}
            {providerQuota.rateLimitRemainingTokens !== null &&
            providerQuota.rateLimitLimitTokens !== null ? (
              <span>
                {formatTokens(providerQuota.rateLimitRemainingTokens)}/
                {formatTokens(providerQuota.rateLimitLimitTokens)} tok/min left
              </span>
            ) : null}
          </div>
        ) : (
          <span className="max-w-[70ch] text-(length:--text-small) leading-5 text-muted-foreground">
            Not every API returns remaining credit balance on requests. Click
            Check live quota to read live allowance or rate-limit headers from
            your endpoint.
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {onCheckLiveQuota ? (
          <Button
            size="sm"
            variant="outline"
            disabled={testingConnection}
            pending={testingConnection}
            onClick={onCheckLiveQuota}
          >
            Check live quota
          </Button>
        ) : null}
        {billingUrl ? (
          <a
            className="inline-flex min-h-6 items-center text-xs font-medium text-primary underline-offset-2 hover:underline"
            href={billingUrl}
            rel="noreferrer"
            target="_blank"
          >
            Provider billing ↗
          </a>
        ) : null}
      </div>
    </div>
  );
}
