import type {
  NeedsYouDetails,
  NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
export type AnswerReceipt = {
  roles: NeedsYouDetails["applications"];
  result: NeedsYouTriageCommandOutput<"answer_needs_you_group">;
  description: string;
  /** The question and the value saved, named again if Undo can't reach a form. */
  answered?: { question: string; value: string };
};
