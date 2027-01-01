import { type AiUsageSummary } from "@nestor/contracts";
import { useCallback, useEffect, useState } from "react";

import { createReadCache } from "../settings-read-cache";

import { sentInLastThirtyDays } from "../../shared/home-sent";

import type { AiBridge } from "./use-ai-provider-draft";
const usageCache = createReadCache<AiUsageSummary>();

export function useProviderUsage(aiBridge: AiBridge | undefined) {
  const [usage, setUsage] = useState<AiUsageSummary | null>(() =>
    usageCache.read(aiBridge),
  );
  const [applicationsSent30d, setApplicationsSent30d] = useState<number | null>(
    null,
  );
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [spendExpandedWhenEmpty, setSpendExpandedWhenEmpty] = useState(false);

  const loadUsage = useCallback(async () => {
    if (!aiBridge) return;
    setUsageLoading(true);
    setUsageError(null);
    try {
      // The denominator is Home's own 30-day sent count: one per tracked
      // job sent in the window. Summing per-site yields counted a job once
      // for every site that listed it, and counted application records
      // rather than sent jobs (399 here beside Home's 336).
      const homeBridge = window.nestor?.home;
      const [summary, home] = await Promise.all([
        aiBridge.getUsageSummary({ windowDays: 30 }),
        typeof homeBridge?.summary === "function"
          ? Promise.resolve(
              homeBridge.summary({
                utcOffsetMinutes: -new Date().getTimezoneOffset(),
              }),
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      usageCache.write(aiBridge, summary);
      setUsage(summary);
      setApplicationsSent30d(home ? sentInLastThirtyDays(home.recent) : null);
    } catch (reason) {
      setUsageError(
        reason instanceof Error ? reason.message : "Could not load AI usage.",
      );
    } finally {
      setUsageLoading(false);
    }
  }, [aiBridge]);

  useEffect(() => {
    if (!aiBridge) return;
    void loadUsage();
  }, [aiBridge, loadUsage]);

  return {
    usage,
    applicationsSent30d,
    usageLoading,
    usageError,
    spendExpandedWhenEmpty,
    setSpendExpandedWhenEmpty,
    loadUsage,
  };
}
