import {
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveAssistantStatus,
  type LiveInterview,
} from "@nestor/contracts";
import type { LiveViewState } from "../state/apply-live-event";

/** The model that answers in this type of call. */
export const answerRoute = (
  { answer, overrides }: LiveAssistantStatus,
  interview: LiveInterview = "general",
) =>
  (LIVE_TECHNICAL_INTERVIEWS.includes(interview) && overrides?.technical) ||
  answer;

/**
 * How the provider's model stands. Null when it answers nothing, because in a
 * development build other tools do.
 */
export function providerRoute({ answer, overrides }: LiveAssistantStatus) {
  if (!answer.local) return answer;
  const later = overrides?.summary;
  return later && !later.local ? later : null;
}

/** An AI can answer in the running call. */
export const canAnswer = ({
  status,
  session,
}: Pick<LiveViewState, "status" | "session">) =>
  answerRoute(status, session?.interview).ready;
