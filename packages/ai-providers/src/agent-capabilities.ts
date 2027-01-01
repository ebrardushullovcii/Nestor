import { z } from "zod";

export const EmptyInputSchema = z.object({});

export {
  findBulletsOnTwoCards,
  buildWriterProfileOutline,
  resumeLengthBudget,
} from "./assistant-tasks/resume-writer-outline";

export { runResumeGenerationAgentTask } from "./assistant-tasks/resume-generation-task";

export { runProfileCopilotAgentTask } from "./assistant-tasks/profile-copilot-task";

export { runResumeEditAgentTask } from "./assistant-tasks/resume-edit-task";
