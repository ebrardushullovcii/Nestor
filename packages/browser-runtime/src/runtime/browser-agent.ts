// The one place where the browser runtime uses the browser agent. Searching a
// job site still runs the agent from here; everything else stays generic.
export {
  BOT_CHECK_CHALLENGE_SELECTOR,
  createApplyPageHands,
  createSearchResultCache,
  readCachedSearchResult,
  runJobSearchAgent,
  type AgentConfig,
  type AgentExtractorPageType,
  type AgentResult,
  type LLMClient,
  type PageApiReadResult,
} from "@nestor/browser-agent";
