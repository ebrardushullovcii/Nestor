import { parseToolArguments, type AgentLoopTool } from "@nestor/agent-runtime";
import {
  JobSiteProfileReportSchema,
  type JobSiteProfileReport,
} from "@nestor/contracts";
import {
  isOpaqueUrlSecretValue,
  isVerificationMailboxUrl,
  sanitizeDurableMailboxEvidence,
  sanitizeRecordedUrl,
  traceSafe,
} from "@nestor/core/run-trace";
import { z } from "zod";

// The model identifies the profile. Only retain an observed, reusable path.
function profilePath(raw: string | null): string | null {
  const safe = sanitizeRecordedUrl(raw);
  if (!safe || isVerificationMailboxUrl(safe)) return null;
  const url = new URL(safe);
  url.search = "";
  url.hash = "";
  try {
    const path = decodeURIComponent(url.pathname);
    if (path.includes("@") || path.split("/").some(isOpaqueUrlSecretValue))
      return null;
  } catch {
    return null;
  }
  return reportText(url.href) === url.href ? url.href : null;
}

export function reportText(value: string): string {
  return sanitizeDurableMailboxEvidence(String(traceSafe(value)));
}

const nonBlank = { type: "string", minLength: 1, pattern: "\\S" };
const report = JobSiteProfileReportSchema.shape;
const finishArgs = JobSiteProfileReportSchema.extend({
  profileUrl: z.string().nullable(),
});

/** Standalone setup finishes with the report. Apply records it immediately
 * and can continue on the job even if the board needs further work. */
export function siteProfileReportTool(
  pages: {
    currentUrl: () => string | null | undefined;
    visitedUrls: () => Iterable<string>;
  },
  save?: (report: JobSiteProfileReport, uploadedDocumentId?: string) => boolean,
): AgentLoopTool {
  const name = save ? "record_site_profile" : "finish";
  const applyArgs = finishArgs
    .omit({ personStep: true })
    .extend({ uploadedDocumentId: z.string().trim().min(1).optional() });
  return {
    definition: {
      type: "function",
      function: {
        name,
        description: save
          ? "Save a report beside this job source after creating its account or editing its reusable profile. Include what the board kept and any gaps. Do not report an ordinary login, unrelated employer account or application as a shared profile change. Continue the application after recording."
          : "Report observed results, invite review and explain anything left, including any manual step on the open page.",
        parameters: {
          type: "object",
          properties: {
            account: {
              type: "string",
              enum: report.account.options,
              description:
                "Use created for a confirmed new account in this run, including registration that immediately signed in. Use signed_in for a returning account or when creation is unconfirmed.",
            },
            profile: { type: "string", enum: report.profile.options },
            resume: { type: "string", enum: report.resume.options },
            ...(save
              ? {
                  uploadedDocumentId: {
                    ...nonBlank,
                    description:
                      "When you uploaded a CV to this shared profile, give its exact upload documentId. Omit for an existing file.",
                  },
                }
              : {
                  personStep: {
                    type: ["string", "null"],
                    minLength: 1,
                    pattern: "\\S",
                    description:
                      "One short instruction for Needs you when only the person can supply a required fact or complete a step. Omit or use null for a review suggestion, optional detail, site problem or software failure. Never include secrets or private links.",
                  },
                }),
            summary: nonBlank,
            updatedFields: {
              type: "array",
              items: nonBlank,
              description:
                "Use the site's readable field labels, without internal data keys or field IDs.",
            },
            remaining: {
              type: "array",
              items: nonBlank,
              description:
                "List only unfinished requirements or requested changes as short field or step names, such as Phone number or Sign-in. Keep instructions out of these labels. Use [] for a complete profile. Put optional suggestions and review reminders in summary.",
            },
            profileUrl: {
              type: ["string", "null"],
              description:
                'The review button takes the person here. Use "current_page" when viewing the saved profile or its editor. Otherwise use an absolute profile or review URL you visited. Omit the query and fragment. Use null if no stable profile page was available. Never use a login, verification or private link.',
            },
          },
          required: Object.keys(report).filter((key) => key !== "personStep"),
          additionalProperties: false,
        },
      },
    },
    execute: async (raw) => {
      const parsed = await (save ? applyArgs : finishArgs).safeParseAsync(
        parseToolArguments(raw),
      );
      if (!parsed.success)
        return {
          kind: "ok",
          status: "failed",
          content: name + " contract: " + parsed.error.message,
        };
      const {
        uploadedDocumentId,
        ...result
      }: JobSiteProfileReport & { uploadedDocumentId?: string | undefined } =
        parsed.data;
      const summary = reportText(result.summary);
      const url = profilePath(
        result.profileUrl === "current_page"
          ? (pages.currentUrl() ?? null)
          : result.profileUrl,
      );
      const profileUrl =
        url &&
        Array.from(pages.visitedUrls()).some(
          (seen) => profilePath(seen) === url,
        )
          ? url
          : null;
      const data = {
        ...result,
        ...(result.personStep
          ? { personStep: reportText(result.personStep) }
          : {}),
        profileUrl,
        summary,
        updatedFields: result.updatedFields.map(reportText),
        remaining: result.remaining.map(reportText),
      };
      if (save) {
        const saved = uploadedDocumentId
          ? save(data, uploadedDocumentId)
          : save(data);
        return {
          kind: "ok",
          status: saved ? "done" : "failed",
          content: saved
            ? profileUrl
              ? "Profile report and review link saved in Job sites. Continue the selected job. This did not submit it."
              : "Report saved without a direct profile link. The button will open the job site. If you saw a stable profile page, you can record the report again with that URL. Continue the selected job. This did not submit it."
            : "This job source changed or was removed. The report could not be saved. The board itself is unchanged by this tool.",
        };
      }
      return {
        kind: "finish",
        finish: {
          reason: summary,
          stuck: false,
          needsPerson:
            result.account === "sign_in_needed" || !!result.personStep,
          data,
        },
      };
    },
  };
}
