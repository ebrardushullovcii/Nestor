import { atsProviderForUrl } from "@nestor/browser-agent/public-board-feed";
import {
  canonicalJobSiteUrl,
  jobSiteLabel,
  siteComparisonKey,
  type JobDiscoveryTarget,
} from "@nestor/contracts";
import { inferSourceIntelligenceFromTarget } from "../instructions/workspace-source-intelligence";

export function buildProbeTarget(
  canonicalUrl: string,
  boardLabel?: string | null,
): JobDiscoveryTarget {
  return {
    id: "probe_candidate",
    label: boardLabel?.trim() || jobSiteLabel(canonicalUrl),
    startingUrl: canonicalUrl,
    enabled: true,
    adapterKind: "auto",
    customInstructions: null,
    instructionStatus: "missing",
    validatedInstructionId: null,
    draftInstructionId: null,
    lastDebugRunId: null,
    lastVerifiedAt: null,
    staleReason: null,
  };
}

/** Source-generic provider key resolved via the existing capability rules. */
export function detectProviderKeyForUrl(canonicalUrl: string): string | null {
  const intelligence = inferSourceIntelligenceFromTarget({
    target: buildProbeTarget(canonicalUrl),
    currentArtifact: null,
  });
  return intelligence.provider?.key ?? atsProviderForUrl(canonicalUrl);
}

/** Only collapse provider host aliases for the same feed and same page.
 * The provider identifier alone can describe a whole platform or tenant. */
export function providerBoardKeyForUrl(url: string): string | null {
  const canonical = canonicalJobSiteUrl(url);
  if (!canonical) return null;
  const { provider } = inferSourceIntelligenceFromTarget({
    target: buildProbeTarget(canonical),
    currentArtifact: null,
  });
  if (!provider?.publicApiUrlTemplate) return null;
  const page = new URL(canonical);
  page.hostname = "alias.invalid";
  return JSON.stringify([
    siteComparisonKey(provider.publicApiUrlTemplate),
    siteComparisonKey(page.href),
  ]);
}

export function sourceKeys(url: string) {
  const board = providerBoardKeyForUrl(url);
  return board ? [siteComparisonKey(url), board] : [siteComparisonKey(url)];
}
