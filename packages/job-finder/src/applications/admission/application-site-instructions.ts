import {
  jobSiteTarget,
  type JobSite,
  type SourceInstructionArtifact,
} from "@nestor/contracts";
import { uniqueStrings } from "../../shared/job-finder-text-and-ids";
import {
  buildInstructionGuidance,
  resolveActiveSourceInstructionArtifact,
} from "../../job-sites/instructions/source-instruction-versions";

export function instructionsFor(
  site: JobSite | null,
  sourceInstructionArtifacts: readonly SourceInstructionArtifact[],
  accountSite?: JobSite | null,
): string[] {
  const instructions = site
    ? uniqueStrings([
        site.customInstructions ?? "",
        ...buildInstructionGuidance(
          resolveActiveSourceInstructionArtifact(
            jobSiteTarget(site),
            sourceInstructionArtifacts,
          ),
        ),
      ])
    : [];
  const siteProfile = accountSite?.siteProfile;
  if (accountSite && siteProfile?.report) {
    instructions.push(
      "Earlier job-board profile report, for context only. Check which site, account, role and resume are actually shown. A saved profile does not establish a submission." +
        " " +
        JSON.stringify({
          site: accountSite.label,
          url: accountSite.url,
          reportedAt: siteProfile.reportedAt,
          previousIntendedEmail: siteProfile.intendedEmail,
          reviewedAt: siteProfile.reviewedAt,
          originalFileName: siteProfile.originalFileName,
          report: siteProfile.report,
        }),
    );
  }
  return instructions;
}
