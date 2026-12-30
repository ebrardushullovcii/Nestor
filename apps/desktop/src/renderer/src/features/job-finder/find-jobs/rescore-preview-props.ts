import type { JobCommandInput, RescoreSavedScope } from "@nestor/contracts";
import { type Ref } from "react";

export type Selection = JobCommandInput<"rescore_selected_preview">;
export type RescoreOpenRequest = Selection | { scope: RescoreSavedScope };
export type RescoreSelection = (request: RescoreOpenRequest) => void;
export interface RescoreSavedJobsProps {
  /** The same dialog stays mounted if a live list loses its selection. */
  ref?: Ref<RescoreSelection>;
  onSelectedQueued?: () => void;
  onOpenAiSettings?: () => void;
  /** False hides the action: there is no saved job to score again. */
  available: boolean;
}
