import {
  AssistantRecommendedSourceSchema,
  AssistantRecommendedSourcesPartSchema,
} from "@nestor/contracts";
import { z } from "zod";
import { assistantToolParameters } from "../../actions/command-tools";
import { defineTool } from "../../turns/tool-kit";
import { plural } from "../job-and-tool-display";

const input = AssistantRecommendedSourcesPartSchema.omit({ type: true }).extend(
  {
    sources: z
      .array(AssistantRecommendedSourceSchema.omit({ provider: true }))
      .min(1),
  },
);

export const recommendJobSourcesTool = defineTool({
  name: "recommend_job_sources",
  group: "jobs",
  effect: "read",
  description:
    "Show job sites for the person to compare and select without adding them. Summarize the search, give public HTTP(S) job-page URLs, labels, reasons (in plain human English stating where the evidence came from — e.g. 'active direct ATS feed' vs careers page vs browser check — and openings posted in the last 30 days vs older than 30 days and total raw listings when observed; never include raw JSON camelCase keys like activeFeedVerified, recent30d, olderThan30d, or unsavedRecent30d) and regions, and include a linked example only when observed, with its posted date when the page shows one. Prefer fresh (posted in the last 30 days), open, relevant openings outside saved jobs (from probe_job_sources readFreshUnsaved); never cite an older-than-30-days or expired posting as active hiring. Explain overlap, staleness and uncertainty plainly. Showing the card does not verify sites or openings. The person can compare openings, save specific postings to Found, or optionally add/undo selected sites.",
  input,
  parameters: assistantToolParameters(input),
  label: () => "Showing recommended job sites",
  execute({ summary, sources }, { session }) {
    session.assertCurrent();
    return Promise.resolve({
      summary: `Presented ${plural(sources.length, "job site")} for selection. No sites added.`,
      parts: [{ type: "recommended_sources", summary, sources }],
    });
  },
});
