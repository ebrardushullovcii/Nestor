import type { ProfileSetupState } from "@nestor/contracts";

export type ProfileSetupReviewItem = ProfileSetupState["reviewItems"][number];

export type ProfileSetupReviewItemDisplay = ProfileSetupReviewItem & {
  savedStatus: ProfileSetupReviewItem["status"];
  statusSource: "saved" | "draft";
};
