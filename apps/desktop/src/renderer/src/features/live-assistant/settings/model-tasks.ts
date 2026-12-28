export const tasks = [
  { value: "technical", label: "Technical" },
  { value: "vision", label: "Screenshots" },
  { value: "compaction", label: "Background" },
  { value: "summary", label: "Summary" },
] as const;
export type Task = (typeof tasks)[number]["value"];
export const hints: Record<Task, string> = {
  technical:
    "For text and spoken questions in Technical and Introduction + technical calls.",
  vision:
    "For screenshots and attached images in any call. Choose a model that can read images.",
  compaction:
    "Decides whether unclear speech was a question, and shortens long calls. Clear questions don’t wait for it.",
  summary:
    "Creates notes, reviews answers and drafts the follow-up email. Practice uses the after-call default.",
};
