import type { ApplyRawPageHands } from "@nestor/contracts";
import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { AgentExtractorPageType, LLMClient } from "./browser-agent";
import type { BrowserPageHost } from "../runtime-types";
import { validateJobPostings } from "../playwright-browser-runtime-utils";
import type {
  JobPageExtractionInput,
  JobPageExtractor,
} from "./runtime-options";

export function createJobPageExtractorBridge(jobExtractor: JobPageExtractor) {
  return {
    extractJobsFromPage: async (input: {
      pageText: string;
      pageUrl: string;
      pageType: AgentExtractorPageType;
      maxJobs: number;
      excludedCanonicalUrls?: readonly string[];
      selectionContext?: string;
      signal?: AbortSignal;
      onStreamEvent?: JobPageExtractionInput["onStreamEvent"];
    }) => {
      const extractionInput: JobPageExtractionInput = {
        pageText: input.pageText,
        pageUrl: input.pageUrl,
        pageType: input.pageType,
        maxJobs: input.maxJobs,
        ...(input.excludedCanonicalUrls
          ? { excludedCanonicalUrls: input.excludedCanonicalUrls }
          : {}),
        ...(input.selectionContext
          ? { selectionContext: input.selectionContext }
          : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(input.onStreamEvent ? { onStreamEvent: input.onStreamEvent } : {}),
      };

      const jobs = validateJobPostings(
        await jobExtractor(extractionInput),
        input.pageUrl,
      );

      return jobs.map((job) => ({
        needsRenderedPage: job.needsRenderedPage,
        sourceJobId: job.sourceJobId,
        canonicalUrl: job.canonicalUrl,
        applicationUrl: job.applicationUrl,
        title: job.title,
        company: job.company,
        location: job.location,
        description: job.description,
        summary: job.summary,
        postedAt: job.postedAt,
        postedAtText: job.postedAtText,
        providerUpdatedAt: job.providerUpdatedAt,
        salaryText: job.salaryText,
        workMode: job.workMode,
        applyPath: job.applyPath,
        easyApplyEligible: job.easyApplyEligible,
        keySkills: job.keySkills,
        responsibilities: job.responsibilities,
        minimumQualifications: job.minimumQualifications,
        preferredQualifications: job.preferredQualifications,
        seniority: job.seniority,
        employmentType: job.employmentType,
        department: job.department,
        team: job.team,
        employerWebsiteUrl: job.employerWebsiteUrl,
        employerDomain: job.employerDomain,
        benefits: job.benefits,
        ...(job.searchRejection
          ? { searchRejection: job.searchRejection }
          : {}),
      }));
    },
  };
}

export function createAgentChatWithToolsBridge(
  chatWithTools: NonNullable<JobFinderAiClient["chatWithTools"]>,
): LLMClient {
  return {
    chatWithTools,
  };
}

/**
 * ADR 0013 compact-first discovery can finish without model tools. When the
 * configured client lacks `chatWithTools`, keep a rejecting stub so escalation
 * fails with the same honest warning instead of skipping the page scan.
 */
export function resolveAgentDiscoveryChatWithTools(
  chatWithTools: JobFinderAiClient["chatWithTools"] | undefined,
): NonNullable<JobFinderAiClient["chatWithTools"]> {
  return (
    chatWithTools ??
    (() =>
      Promise.reject(
        new Error(
          "AI client does not support tool calling. Cannot run agent discovery.",
        ),
      ))
  );
}

/** Resolve control references on the current page. Only the host handles secrets. */
export function createSitePageMechanics(
  mechanics: ApplyRawPageHands,
  host: BrowserPageHost,
): ApplyRawPageHands {
  const targetFor = (
    raw: Awaited<ReturnType<ApplyRawPageHands["readPage"]>>,
    ref: string,
  ) => {
    const control = raw.controls.find(
      (entry) => (entry.ref ?? `c${entry.index}`) === ref,
    );
    return control
      ? {
          controlIndex: control.index,
          id: control.id,
          name: control.name,
          ...(control.frame ? { frame: control.frame } : {}),
        }
      : null;
  };
  const fillCredential =
    (fill: BrowserPageHost["fillSavedCredential"]) =>
    async (ref: string, credentialId: string) => {
      const raw = await mechanics.readPage();
      const target = targetFor(raw, ref);
      return target && fill
        ? fill({ url: raw.url ?? "", credentialId, target })
        : false;
    };
  const listCredentials =
    (list: BrowserPageHost["listSavedCredentials"]) => async () =>
      list?.((await mechanics.readPage()).url ?? "") ?? {
        available: false,
        credentials: [],
        message: "The vault is unavailable.",
      };
  return {
    ...mechanics,
    listSavedCredentials: listCredentials(host.listSavedCredentials),
    fillSavedCredential: fillCredential(host.fillSavedCredential),
    listAccountDrafts: listCredentials(host.listAccountDrafts),
    fillAccountDraft: fillCredential(host.fillAccountDraft),
    generateAccountCredential: async ({ username, passwordRefs }) => {
      const raw = await mechanics.readPage();
      const targets = passwordRefs.flatMap((ref) => targetFor(raw, ref) ?? []);
      if (
        !host.generateAccountCredential ||
        targets.length !== passwordRefs.length
      )
        return {
          ok: false,
          credentialId: null,
          origin: null,
          username,
          message:
            "The vault or named password fields are unavailable; observe again or report the app error.",
        };
      return host.generateAccountCredential({
        url: raw.url ?? "",
        username,
        targets,
      });
    },
    ...(host.resolveAccountCredential
      ? { resolveAccountCredential: host.resolveAccountCredential }
      : {}),
  };
}
