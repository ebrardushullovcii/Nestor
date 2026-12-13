import { classifyFailure } from "@renderer/features/job-finder/lib/describe-failure";

/**
 * Why Apply stopped, as one plain sentence in the words of the buttons
 * beside it (Try again, Apply by hand). The engine's own text ("The
 * dedicated browser could not load this employer page, so preparation
 * stopped… Retry preparation…") repeated itself, named machinery and
 * offered a recovery the buttons already are, so it never reaches the
 * screen whole: known causes get their own sentence, and an unknown reason
 * keeps its first recorded sentence.
 */
export function applyFailureCause(reason: string | null | undefined): string {
  const text = reason?.trim() ?? "";
  if (!text) return GENERIC;
  // A domain or URL in a recorded stop is part of the sentence.
  const first = text.split(/(?<=[.!?])\s+|\n/u, 1)[0]!.trim();
  if (PAGE_NOT_OPENED.test(first)) return "Apply couldn’t open this job’s page.";
  // A timeout can be the model or a form control. A missing file needn't
  // be a resume, and a missing record needn't be the employer's page.
  const known = KIND_CAUSE[classifyFailure(first)];
  if (known) return known;
  return /[.!?…]["”]?$/u.test(first) ? first : `${first}.`;
}

/** A failure alone does not establish what the site received. */
export function applyFailureLine(reason: string | null | undefined): string {
  return applyFailureCause(reason);
}

const GENERIC = "Apply couldn’t finish this application.";

const PAGE_NOT_OPENED =
  /could not (?:load|open) (?:this|the) (?:employer|application) page|could not open the application page|ApplicationNavigationError/iu;

const KIND_CAUSE: Partial<Record<ReturnType<typeof classifyFailure>, string>> =
  {
    offline: "Apply couldn’t connect.",
    timed_out: "Apply timed out.",
    paused: "Work was paused before Apply finished.",
    file_missing: "Apply couldn’t open a file.",
  };
