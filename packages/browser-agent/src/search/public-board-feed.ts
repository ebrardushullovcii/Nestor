/** What other packages use to read public job boards. */
export {
  probeEmployerDestinationHtml,
  probeStructuredAtsPosting,
} from "./feeds/board-posting";

export { collectPublicFeed } from "./feeds/collect-public-feed";
export type {
  EmployerDestinationHtmlPosting,
  EmployerDestinationHtmlProbeResult,
} from "./feeds/employer-destination-html";

export { readPublicBoardEmployerName } from "./feeds/feed-employer";
export type { StructuredAtsPostingProbeResult } from "./feeds/feed-values";
export {
  atsProviderForUrl,
  hasStructuredAtsPostingAdapter,
  isActiveOpeningsListingUrl,
  listsOnlyActiveOpeningsForUrl,
  publicBoardFeedUrl,
} from "./feeds/public-boards";
