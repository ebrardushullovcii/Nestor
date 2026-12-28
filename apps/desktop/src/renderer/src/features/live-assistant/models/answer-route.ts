import {
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveAssistantStatus,
  type LiveInterview,
} from "@nestor/contracts";
import type { LiveViewState } from "../state/apply-live-event";

/** An attached picture takes precedence over the type of interview. */
export function answerOverride(interview?: LiveInterview, picture = false) {
  if (picture) return "vision";
  return LIVE_TECHNICAL_INTERVIEWS.includes(interview ?? "general")
    ? "technical"
    : undefined;
}

/** The model that answers in this type of call. */
export const answerRoute = (
  { answer, overrides }: LiveAssistantStatus,
  interview?: LiveInterview,
  picture = false,
) => {
  const task = answerOverride(interview, picture);
  return (task && overrides?.[task]) || answer;
};

/**
 * How the provider's model stands. Null when it answers nothing, because in a
 * development build other tools do.
 */
export function providerRoute({
  answer,
  practice,
  overrides,
}: LiveAssistantStatus) {
  if (!answer.local) return answer;
  if (practice && !practice.local) return practice;
  return Object.values(overrides ?? {}).find((route) => !route.local) ?? null;
}

/** An AI can answer in the running call. */
export const canAnswer = (
  { status, session }: Pick<LiveViewState, "status" | "session">,
  picture = false,
) => answerRoute(status, session?.interview, picture).ready;
