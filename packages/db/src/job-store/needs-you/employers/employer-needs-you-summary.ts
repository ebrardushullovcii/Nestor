import {
  EmployerNeedsYouSummarySchema,
  type EmployerNeedsYouSummary,
} from "@nestor/contracts";
import type { OpenEmployerNeedsYouRow } from "./employer-needs-you-rows";
import { normalizeEmployerKey } from "./employer-needs-you";

const MAX_SAMPLE_PROMPTS = 5;

const MAX_TASK_IDS = 50;

const MAX_SAMPLE_PROMPT_CHARS = 180;

function compactPrompt(prompt: string): string {
  const clean = prompt.replace(/\s+/gu, " ").trim();
  if (clean.length <= MAX_SAMPLE_PROMPT_CHARS) return clean;
  return `${clean.slice(0, MAX_SAMPLE_PROMPT_CHARS - 1).trimEnd()}…`;
}

/**
 * Groups open employer `Needs you` rows into per-employer summaries sorted by
 * highest unresolved task fan-out first.
 */
export function summarizeEmployerNeedsYouRows(
  rows: readonly OpenEmployerNeedsYouRow[],
  options: { excludeJobId?: number } = {},
): EmployerNeedsYouSummary[] {
  type Bucket = {
    companyCounts: Map<string, number>;
    taskIds: Set<number>;
    questionIds: Set<number>;
    accessIds: Set<number>;
    waitingApplicationIds: Set<number>;
    samplePrompts: string[];
    seenPromptKeys: Set<string>;
  };

  const buckets = new Map<string, Bucket>();
  for (const row of rows) {
    if (
      options.excludeJobId !== undefined &&
      row.jobId === options.excludeJobId
    )
      continue;
    let bucket = buckets.get(row.employerKey);
    if (!bucket) {
      bucket = {
        companyCounts: new Map(),
        taskIds: new Set(),
        questionIds: new Set(),
        accessIds: new Set(),
        waitingApplicationIds: new Set(),
        samplePrompts: [],
        seenPromptKeys: new Set(),
      };
      buckets.set(row.employerKey, bucket);
    }
    if (row.company) {
      bucket.companyCounts.set(
        row.company,
        (bucket.companyCounts.get(row.company) ?? 0) + 1,
      );
    }
    bucket.taskIds.add(row.taskId);
    if (row.kind === "question") bucket.questionIds.add(row.taskId);
    else bucket.accessIds.add(row.taskId);
    bucket.waitingApplicationIds.add(row.applicationId);

    const promptText = compactPrompt(row.prompt);
    const promptKey = promptText.toLowerCase();
    if (
      promptText &&
      !bucket.seenPromptKeys.has(promptKey) &&
      bucket.samplePrompts.length < MAX_SAMPLE_PROMPTS
    ) {
      bucket.seenPromptKeys.add(promptKey);
      bucket.samplePrompts.push(promptText);
    }
  }

  const summaries: EmployerNeedsYouSummary[] = [];
  for (const [employerKey, bucket] of buckets) {
    if (bucket.taskIds.size === 0 || bucket.waitingApplicationIds.size === 0)
      continue;
    // Prefer the most frequent display spelling, then shortest clean name.
    const company =
      [...bucket.companyCounts.entries()].sort((a, b) => {
        if (b[1] !== a[1]) return b[1] - a[1];
        if (a[0].length !== b[0].length) return a[0].length - b[0].length;
        return a[0].localeCompare(b[0]);
      })[0]?.[0] ?? employerKey;

    summaries.push(
      EmployerNeedsYouSummarySchema.parse({
        company,
        employerKey,
        openTaskCount: bucket.taskIds.size,
        questionCount: bucket.questionIds.size,
        accessCount: bucket.accessIds.size,
        waitingApplicationCount: bucket.waitingApplicationIds.size,
        samplePrompts: bucket.samplePrompts,
        taskIds: [...bucket.taskIds]
          .sort((a, b) => a - b)
          .slice(0, MAX_TASK_IDS),
      }),
    );
  }

  return summaries.sort((a, b) => {
    if (b.openTaskCount !== a.openTaskCount)
      return b.openTaskCount - a.openTaskCount;
    if (b.waitingApplicationCount !== a.waitingApplicationCount)
      return b.waitingApplicationCount - a.waitingApplicationCount;
    return a.company.localeCompare(b.company);
  });
}

/**
 * Returns the unresolved sibling `Needs you` summary for a job's employer,
 * excluding items that only belong to `jobId` itself.
 */
export function buildEmployerNeedsYouSummaryForJob(
  rows: readonly OpenEmployerNeedsYouRow[],
  jobId: number,
  company: string,
): EmployerNeedsYouSummary | null {
  const employerKey = normalizeEmployerKey(company);
  if (!employerKey) return null;
  const relevant = rows.filter(
    (row) => row.employerKey === employerKey && row.jobId !== jobId,
  );
  if (relevant.length === 0) return null;
  return summarizeEmployerNeedsYouRows(relevant)[0] ?? null;
}

export function formatEmployerNeedsYouSkipDetail(
  summary: EmployerNeedsYouSummary,
): string {
  const itemWord = summary.openTaskCount === 1 ? "item" : "items";
  const appWord =
    summary.waitingApplicationCount === 1 ? "application" : "applications";
  const pronoun = summary.openTaskCount === 1 ? "it" : "them";
  return `${summary.company} already has ${summary.openTaskCount} unresolved Needs you ${itemWord} blocking ${summary.waitingApplicationCount} sibling ${appWord}. Resolve ${pronoun} in Needs you before queueing more roles for ${summary.company}.`;
}
