import { BrowserVisualObservationSetSchema } from "@nestor/contracts";
import type { z } from "zod";
import type { ModelStreamEvent } from "../transport/model-request-options";

export interface ExtractJobsFromPageInput {
  /** URLs already returned from this same page part. */
  excludedCanonicalUrls?: readonly string[];
  onStreamEvent?: (event: ModelStreamEvent) => void;
  pageText: string;
  pageUrl: string;
  pageType: "search_results" | "job_detail";
  maxJobs: number;
  selectionContext?: string;
  signal?: AbortSignal;
}

export const BrowserVisualAnalysisResultSchema =
  BrowserVisualObservationSetSchema;

export type BrowserVisualAnalysisResult = z.infer<
  typeof BrowserVisualAnalysisResultSchema
>;
