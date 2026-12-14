import {
  AssistantRecommendedSourceSchema,
  AssistantRecommendedSourcesPartSchema,
} from "@nestor/contracts";
import { z } from "zod";
import { assistantToolParameters } from "../command-tools";
import { defineTool } from "../tool-kit";
import { plural } from "./format";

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
    "Show job sites for the person to compare and select without adding them. Summarize the search, give public HTTP(S) job-page URLs, labels, reasons and regions, and include a linked example only when observed, with its posted date when the page shows one. Prefer fresh, relevant openings outside saved jobs. Explain overlap and uncertainty. Showing the card does not verify sites or openings. The person can check selected boards with Compare openings, ask about specific postings, and save them to Found separately from adding sites.",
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
