import {
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveAssistantStatus,
  type LiveInterview,
} from "@nestor/contracts";

/** The model that answers in this type of call. */
export const answerRoute = (
  { answer, overrides }: LiveAssistantStatus,
  interview: LiveInterview = "general",
) =>
  (LIVE_TECHNICAL_INTERVIEWS.includes(interview) && overrides?.technical) ||
  answer;
