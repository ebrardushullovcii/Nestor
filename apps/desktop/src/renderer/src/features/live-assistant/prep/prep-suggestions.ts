import {
  LIVE_TECHNICAL_INTERVIEWS,
  type LiveInterviewBrief,
} from "@nestor/contracts";

interface PrepSuggestion {
  label: string;
  question: string;
}

/** First questions for what is known about the call. Nothing is asked until one is pressed. */
export function prepSuggestions(
  { facts, interview }: LiveInterviewBrief,
  context: string,
  hasNotes: boolean,
): PrepSuggestion[] {
  const { company, id } = facts.job;
  const technical = LIVE_TECHNICAL_INTERVIEWS.includes(interview);
  const known = !!id || !!context.trim() || interview !== "general";
  const list: (PrepSuggestion | false)[] = [
    !known && {
      label: "Plan the call",
      question:
        "Help me plan this call. Ask me about the people and goal first, then suggest a short agenda.",
    },
    known && {
      label: id ? "Likely questions for this role" : "Likely questions",
      question: `Which ${technical ? "technical " : ""}questions are they most likely to ask me${id ? " for this role" : " in this call"}, and what should each answer include?`,
    },
    {
      label: "Questions to ask them",
      question: "What are the best questions for me to ask them, and why?",
    },
    !!company && {
      label: "About the company",
      question: `What should I know about ${company} before this call?`,
    },
    !id &&
      known && {
        label: "Plan my opening",
        question:
          "Using the call details, suggest a short opening and the first point to cover.",
      },
    hasNotes && {
      label: "Sum up my notes",
      question: "Sum up what I should remember from my notes for this call.",
    },
  ];
  return list.filter((item): item is PrepSuggestion => !!item);
}
