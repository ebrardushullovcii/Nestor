import type {
  ApplyClickFacts,
  SubmissionActionRequest,
} from "@nestor/contracts";

export function safePage(url: string) {
  const parsed = URL.parse(url);
  return parsed && ["https:", "http:"].includes(parsed.protocol)
    ? { origin: parsed.origin, safePath: parsed.pathname }
    : { origin: null, safePath: null };
}

export function clickFacts(
  before: string,
  after: string,
  requestsAfterClick: SubmissionActionRequest[],
): ApplyClickFacts {
  const pageBefore = safePage(before),
    pageAfter = safePage(after);
  return {
    pageBefore,
    pageAfter,
    requestsAfterClick,
    urlChanged:
      pageBefore.origin !== pageAfter.origin ||
      pageBefore.safePath !== pageAfter.safePath,
  };
}
