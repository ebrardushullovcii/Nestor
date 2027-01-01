import type * as AiProviders from "@nestor/ai-providers";
import type * as BrowserAgent from "@nestor/browser-agent";
import type * as BrowserRuntime from "@nestor/browser-runtime";
import type { JobDetail, ReadDiscoveryPostingPage } from "@nestor/contracts";
import { isSpecificApplyUrl } from "@nestor/db/job-store";
import { normalizeListingUrlKey } from "./listing-read-identity";

export function createPostingReadClients(
  readHttpPage: ReadDiscoveryPostingPage | undefined,
) {
  let sharedHttpPageReader: ReadDiscoveryPostingPage | null =
    readHttpPage ?? null;
  let browserAgentPromise: Promise<typeof BrowserAgent> | null = null;
  let browserRuntimePromise: Promise<typeof BrowserRuntime> | null = null;
  let aiProvidersPromise: Promise<typeof AiProviders> | null = null;
  const loadBrowserAgent = () =>
    (browserAgentPromise ??= import("@nestor/browser-agent"));
  const loadBrowserRuntime = () =>
    (browserRuntimePromise ??= import("@nestor/browser-runtime"));
  const loadAiProviders = () =>
    (aiProvidersPromise ??= import("@nestor/ai-providers"));
  const getHttpPageReader = async (): Promise<ReadDiscoveryPostingPage> => {
    if (!sharedHttpPageReader) {
      const { createHttpPageReader } = await loadBrowserRuntime();
      sharedHttpPageReader ??= createHttpPageReader();
    }
    return sharedHttpPageReader;
  };
  return { loadBrowserAgent, loadAiProviders, getHttpPageReader };
}

export function createAtsCandidateUrlReader(
  loadBrowserAgent: () => Promise<typeof BrowserAgent>,
) {
  return async (
    job: JobDetail,
    directExternalApplyUrl: string | undefined,
  ): Promise<string[]> => {
    const raw = [
      directExternalApplyUrl,
      job.url,
      job.applyUrl && isSpecificApplyUrl(job.applyUrl) ? job.applyUrl : null,
      ...job.sightings.flatMap((entry) => [
        entry.applyUrl && isSpecificApplyUrl(entry.applyUrl)
          ? entry.applyUrl
          : null,
        entry.url,
      ]),
    ];
    const seen = new Set<string>();
    const urls: string[] = [];
    const { hasStructuredAtsPostingAdapter } = await loadBrowserAgent();
    for (const candidate of raw) {
      const trimmed = candidate?.trim();
      if (!trimmed) continue;
      const key = normalizeListingUrlKey(trimmed);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (hasStructuredAtsPostingAdapter(trimmed)) {
        urls.push(trimmed);
      }
    }
    return urls;
  };
}
