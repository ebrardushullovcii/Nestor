import type { LiveInterview } from "@nestor/contracts";

export const interviewFocus: Record<LiveInterview, string> = {
  general: "",
  intro:
    "Introduction call. Focus on motivation, relevant experience, role fit, logistics and expectations.",
  technical:
    "Technical interview. Focus on relevant skills, reasoning, trade-offs, implementation and testing.",
  mixed:
    "Introduction and technical interview. Cover both role fit and engineering or practical skills. Match the depth to each question.",
  behavioral:
    "Behavioral interview. Use concrete situations, actions and outcomes only when supported.",
  final:
    "Final round. Focus on impact, collaboration, mutual expectations and outstanding decisions.",
  other:
    "Interview. Follow the stated agenda without assuming a specific round.",
};
