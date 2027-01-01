import type { ApplicationAfterPressObservation } from "@nestor/contracts";
import {
  createResponseTextCompactor,
  MAX_LIVE_RESPONSE_TEXT_CHARS,
  MAX_REPLAY_RESPONSE_TEXT_CHARS,
  type HtmlElementLike,
  type HtmlTextLike,
} from "@nestor/core/run-trace";
import {
  defaultTreeAdapter,
  parse,
  type DefaultTreeAdapterTypes,
} from "parse5";

export { MAX_LIVE_RESPONSE_TEXT_CHARS, MAX_REPLAY_RESPONSE_TEXT_CHARS };

const compactor = createResponseTextCompactor({
  parse,
  isElementNode: (node): node is HtmlElementLike =>
    defaultTreeAdapter.isElementNode(node as DefaultTreeAdapterTypes.Node),
  isTextNode: (node): node is HtmlTextLike =>
    defaultTreeAdapter.isTextNode(node as DefaultTreeAdapterTypes.Node),
});

export const { summarizeHtmlResponse, compactResponseText } = compactor;

/** What one afterPress entry showed, for telling a repeat read from a change. */
function afterPressContent(entry: ApplicationAfterPressObservation): string {
  return JSON.stringify([
    entry.pageUrl,
    entry.title,
    entry.headings,
    entry.pageText,
    entry.validationErrors,
    entry.sendControlPresent,
    entry.otherTab,
    entry.requests,
  ]);
}

/**
 * Storage retention for one send's afterPress list, without losing anything
 * the site said. Every press read is kept, and every later page read
 * (`observe`) that shows something new. A read identical to the one kept
 * just before it adds nothing and is dropped, so a model waiting on an
 * unchanged spinner cannot grow the record, while every confirmation, error
 * or status the site showed along the way stays.
 */
export function retainAfterPressObservations(
  afterPress: readonly ApplicationAfterPressObservation[],
): ApplicationAfterPressObservation[] {
  const kept: ApplicationAfterPressObservation[] = [];
  let previous: string | null = null;
  for (const entry of afterPress) {
    const content = afterPressContent(entry);
    if (entry.tool !== "observe" || content !== previous) kept.push(entry);
    previous = content;
  }
  return kept;
}

/** Compact stored afterPress observations (including legacy raw HTML rows) for prompts/replay. */
export function compactAfterPressObservations(
  afterPress: readonly ApplicationAfterPressObservation[] | undefined,
): ApplicationAfterPressObservation[] | undefined {
  if (!afterPress) return undefined;
  return afterPress.map((observation) => ({
    ...observation,
    requests: observation.requests.map(({ responseText, ...request }) => {
      if (responseText === undefined) return request;
      const compacted = compactResponseText(responseText, undefined, {
        maxChars: MAX_REPLAY_RESPONSE_TEXT_CHARS,
      });
      return compacted === undefined
        ? request
        : { ...request, responseText: compacted };
    }),
  }));
}
