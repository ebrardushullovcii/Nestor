import type { NeedsYouTask } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { sanitizeReopenUrl } from "@nestor/core/run-trace";

/** Pick a fresh entry for this posting, never a different application or
 * an expired step in a wizard. The live tab is always preferred to this URL. */
export function handoffEntryUrl(
  target: string,
  candidates: Array<string | null | undefined>,
  listing: string,
): string | null {
  const safeTarget = sanitizeReopenUrl(target);
  const posting = URL.parse(safeTarget ?? "");
  const isPublicEntry = (url: string): boolean => {
    const candidate = URL.parse(url);

    if (!candidate || (candidate.pathname === "/" && !candidate.search))
      return false;
    function dropsPostingQuery(candidate: URL) {
      return (
        posting?.search &&
        posting.origin === candidate.origin &&
        posting.pathname === candidate.pathname &&
        !candidate.search
      );
    }
    if (dropsPostingQuery(candidate)) return false;
    // A named step inside an apply flow (/<job>/apply/cv, /<job>/apply/additional-info,
    // /<job>/apply/step-2) or a verification endpoint depends on an in-flight tab
    // session and fails when opened in a fresh browser; prefer the posting's
    // public entry URL instead. This reads the address's shape rather than a
    // list of step names, so an unlisted step is never handed out, while a
    // root /apply/<posting-slug> or /apply/<id>/<title> entry stays intact.
    const segments = candidate.pathname.split("/").filter(Boolean);
    const apply = segments.findIndex(
      (segment) => segment.toLowerCase() === "apply",
    );
    const step = apply >= 0 ? segments[apply + 1] : undefined;
    if (
      (step !== undefined &&
        ((apply > 0 &&
          /^[a-z]+(?:[-_][a-z]+)*(?:[-_]?\d{1,2})?$/iu.test(step)) ||
          /^step[-_]?\d+$/iu.test(step))) ||
      segments.at(-1)?.toLowerCase() === "verify"
    ) {
      return false;
    }
    // When staying on the same origin as the posting URL, reject redirected
    // session/application paths whose numeric ID disagrees with the posting
    // ID (e.g. .../16934380/apply/cv vs posting .../16981876-...).
    if (posting && candidate.origin === posting.origin) {
      const postingIds: string[] = posting.pathname.match(/\d{4,}/gu) ?? [];
      const candidateIds: string[] = candidate.pathname.match(/\d{4,}/gu) ?? [];
      function belongsToDifferentPosting() {
        return (
          postingIds.length > 0 &&
          candidateIds.length > 0 &&
          !postingIds.some((id) => candidateIds.includes(id))
        );
      }
      if (belongsToDifferentPosting()) {
        return false;
      }
    }
    return true;
  };
  for (const raw of candidates) {
    const url = sanitizeReopenUrl(raw);
    if (url && isPublicEntry(url)) return url;
  }
  return safeTarget ?? sanitizeReopenUrl(listing);
}

export function accessEntryUrl(
  task: NeedsYouTask,
  work: ReturnType<ApplicationStore["getWork"]>,
  target: string,
  listing: string,
): string | null {
  const recorded = [
    task.blockedUrl,
    task.pageUrl,
    work?.reviewCard?.pageUrl,
    work?.execution.replay.lastUrl,
    work?.execution.blocker?.url,
  ];
  if (task.kind === "other") {
    // A manual page action can itself be on a specific wizard step.
    return (
      recorded.map(sanitizeReopenUrl).find(Boolean) ??
      sanitizeReopenUrl(target) ??
      sanitizeReopenUrl(listing)
    );
  }
  return handoffEntryUrl(
    target,
    task.kind === "captcha" ? recorded : [],
    listing,
  );
}
