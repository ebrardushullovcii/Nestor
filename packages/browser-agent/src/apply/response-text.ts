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
