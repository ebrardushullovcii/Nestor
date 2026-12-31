import { reportSelfLimitHit, selfLimitSlice } from "@nestor/core";
import type { JobPosting } from "@nestor/contracts";
import type {
  AgentDiscoveryOptions,
  BrowserSessionRuntime,
} from "../shared/runtime-types";
import {
  matchesAnyPhrase,
  meetsCompensationMinimum,
  normalizeText,
} from "./catalog-runtime-utils";

export function filterCatalogDiscoveryJobs(
  jobs: readonly JobPosting[],
  searchPreferences: Parameters<BrowserSessionRuntime["runDiscovery"]>[1],
) {
  return jobs.filter((job) => {
    if (job.applyPath !== "easy_apply" || !job.easyApplyEligible) {
      reportSelfLimitHit({
        limit: "catalog_apply_path_veto",
        kind: "veto",
        value: "easy_apply only",
        where:
          "packages/browser-runtime/src/catalog/catalog-browser-session-runtime.ts",
      });
      return false;
    }

    if (
      searchPreferences.companyBlacklist.some(
        (company) => normalizeText(company) === normalizeText(job.company),
      )
    ) {
      return false;
    }

    const matchesRole = matchesAnyPhrase(
      job.title,
      searchPreferences.targetRoles,
    );
    const matchesLocation = matchesAnyPhrase(
      job.location,
      searchPreferences.locations,
    );
    const matchesWorkMode =
      searchPreferences.workModes.length === 0 ||
      searchPreferences.workModes.includes("flexible") ||
      job.workMode.length === 0 ||
      job.workMode.includes("flexible") ||
      job.workMode.some((mode) => searchPreferences.workModes.includes(mode));
    const meetsSalaryExpectation = meetsCompensationMinimum(
      job.salaryText,
      searchPreferences.compensation,
    );

    if (!matchesRole || !matchesLocation)
      reportSelfLimitHit({
        limit: "catalog_keyword_veto",
        kind: "veto",
        value: "title/location phrase match",
        where:
          "packages/browser-runtime/src/catalog/catalog-browser-session-runtime.ts",
      });
    return (
      matchesRole &&
      matchesLocation &&
      matchesWorkMode &&
      meetsSalaryExpectation
    );
  });
}

export function filterCatalogAgentDiscoveryJobs(
  jobs: readonly JobPosting[],
  options: AgentDiscoveryOptions,
) {
  return selfLimitSlice(
    jobs.filter((job) => {
      if (job.applyPath !== "easy_apply" || !job.easyApplyEligible) {
        reportSelfLimitHit({
          limit: "catalog_apply_path_veto",
          kind: "veto",
          value: "easy_apply only",
          where:
            "packages/browser-runtime/src/catalog/catalog-browser-session-runtime.ts",
        });
        return false;
      }

      const matchesRole = matchesAnyPhrase(
        job.title,
        options.searchPreferences.targetRoles,
      );
      const matchesLocation = matchesAnyPhrase(
        job.location,
        options.searchPreferences.locations,
      );
      if (!matchesRole || !matchesLocation)
        reportSelfLimitHit({
          limit: "catalog_keyword_veto",
          kind: "veto",
          value: "title/location phrase match",
          where:
            "packages/browser-runtime/src/catalog/catalog-browser-session-runtime.ts",
        });
      return matchesRole && matchesLocation;
    }),
    0,
    options.targetJobCount,
    "packages/browser-runtime/src/catalog/catalog-browser-session-runtime.ts:102",
  );
}

export function getStartingUrl(options: AgentDiscoveryOptions): string {
  const startingUrl = options.startingUrls
    .map((url) => url.trim())
    .find((url) => url.length > 0);

  if (!startingUrl) {
    throw new Error(
      `Catalog browser runtime requires at least one starting URL for ${options.siteLabel}.`,
    );
  }

  return startingUrl;
}
