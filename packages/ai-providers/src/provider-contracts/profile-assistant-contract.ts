import {
  type AiProfileAssistantBehavior,
  AgentTaskExecutionReceiptSchema,
  NonEmptyStringSchema,
  type ProfileCopilotContext,
  type ProfileCopilotRelevantReviewItem,
  ResumeDraftPatchSchema,
  type CandidateProfile,
  type JobSearchPreferences,
  type ResumeApproach,
} from "@nestor/contracts";
import { z } from "zod";

export const ResumeAssistantReplySchema = z.object({
  content: NonEmptyStringSchema,
  patches: z.array(ResumeDraftPatchSchema).default([]),
  executionReceipt: AgentTaskExecutionReceiptSchema.nullable().optional(),
});

export type ResumeAssistantReply = z.infer<typeof ResumeAssistantReplySchema>;

/** One earlier turn of the Resume Studio Assistant, as the model sees it. */
export interface ResumeAssistantConversationTurn {
  role: "user" | "assistant";
  content: string;
  /**
   * The changes this reply proposed and what became of them, so "do it",
   * "yes" or "the second one" can refer to them.
   */
  proposal: {
    status: "waiting_for_review" | "accepted" | "rejected";
    changes: readonly {
      patchId: string;
      operation: string;
      sectionId: string;
      entryId: string | null;
      bulletId: string | null;
      newText: string | null;
      applied: boolean | null;
    }[];
  } | null;
}

/** One earlier turn of the Profile chat, as the model sees it. */
export interface ReviseCandidateProfileConversationTurn {
  role: "user" | "assistant";
  content: string;
  proposals: readonly {
    summary: string;
    status: "applied" | "rejected" | "waiting_for_review";
  }[];
}

export interface ReviseCandidateProfileInput {
  signal?: AbortSignal;
  profile: CandidateProfile;
  searchPreferences: JobSearchPreferences;
  context: ProfileCopilotContext;
  relevantReviewItems: readonly ProfileCopilotRelevantReviewItem[];
  request: string;
  conversationFacts?: readonly string[];
  /**
   * The last few turns of this conversation, oldest first, so "fix it" or
   * "do the second one" can refer to what was just said or proposed.
   */
  recentConversation?: readonly ReviseCandidateProfileConversationTurn[];
  /** The saved AI behavior for the Profile chat (Settings). */
  assistantBehavior?: AiProfileAssistantBehavior;
  /**
   * The resume level Settings shows for jobs shortlisted from now on,
   * including Original, which is not a search preference.
   */
  resumeApproach?: ResumeApproach;
}

/**
 * The Profile chat's saved behavior, as prompt sentences.
 *
 * Absent behavior means the product's original manner: propose the edits the
 * request implies and keep replies short. Each sentence changes what the
 * assistant volunteers or how long it talks, never what it may invent.
 */
export function describeProfileAssistantBehavior(
  behavior: AiProfileAssistantBehavior | undefined,
): string[] {
  const initiative = behavior?.initiative ?? "suggest";
  const replyStyle = behavior?.replyStyle ?? "brief";
  // A built-app check found Proactive and Only what I ask answering a small
  // request identically: the level sat among twenty tool rules and read as
  // optional, and "mention it in one clause" contradicted the rule that every
  // gap mentioned must be proposed or asked about. Each level now says what
  // to add, or that nothing may be added, in words the model cannot skip.
  return [
    initiative === "answer_only"
      ? "How much to volunteer (the person chose Only what I ask): do only what the person asked. Do not propose, mention, or ask about anything else, not even a gap you notice."
      : initiative === "proactive"
        ? "How much to volunteer (the person chose Proactive): do what the person asked, then look over the whole profile and add up to three further improvements, every time, even after a small request. Each is its own reviewable change with a one-line reason when the saved profile or resume supports it (a skill the resume names that the skills list lacks, vague wording, a missing summary), or one direct question when only the person knows the fact (a missing date or employer). An empty skills list is the first gap to raise, because matching and every resume lean on it: propose the skills the resume or work history names outright, and when it names none, ask which languages, tools and platforms they use."
        : "How much to volunteer (the person chose Suggest a little): do what the person asked, then add exactly one closely related improvement the saved profile or resume supports, as its own reviewable change with a one-line reason. If nothing related is supported, add nothing.",
    replyStyle === "conversational"
      ? "Reply in a conversational tone with the reasoning behind each change, a short paragraph at most."
      : "Reply briefly: one or two plain sentences that say what you prepared or what you found, with no preamble; each proposal card carries its own detail.",
  ];
}

/** User-facing Settings names that differ from stored preference values. */
export const PROFILE_RESUME_APPROACH_VOCABULARY = [
  "resumeApproach is the saved resume level for jobs shortlisted from now on (Settings > AI behavior > Resumes): original_resume is Original and sends the imported resume file exactly as it is, so nothing in it can be edited; conservative is Light, balanced is Tailored and aggressive is Aggressive (opt-in bold job-specific proposals marked as assumptions that require the person's explicit approval of each exact draft before Apply can use it), and each of those writes an editable resume for each job from the profile.",
  "To change the resume level, including onto or off Original, propose set_resume_approach with original_resume, conservative, balanced or aggressive (map the Settings names Light to conservative, Tailored to balanced, Aggressive to aggressive); never tell the person to change it in Settings. A job already on Shortlisted keeps the level it has.",
  "When resumeApproach is original_resume and the person asks to change the resume itself (its wording, length, layout or what it shows), say in one sentence that Original sends their imported file unchanged, and propose set_resume_approach conservative so Job Finder writes a resume they can edit. When the request also implies a profile change, put both in one propose_profile_operations call so a single Apply & save does both.",
].join(" ");
