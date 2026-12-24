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

/** An AI can answer in the running call. */
export const canAnswer = ({
  status,
  session,
}: Pick<LiveViewState, "status" | "session">) =>
  answerRoute(status, session?.interview).ready;
