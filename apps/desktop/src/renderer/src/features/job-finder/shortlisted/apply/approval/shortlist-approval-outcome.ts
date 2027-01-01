import type { useToast } from "@renderer/components/ui/toast";
import { plural } from "../../../lists";

export interface ApprovalResult {
  approved: number[];
  failures: Map<number, string>;
  titles: Map<number, string>;
  queuedCount: number;
  queueError: string | null;
  skippedAggressive: number;
}

interface ApprovalOutcomeDetails {
  ticked: boolean;
  jobTitle: string | undefined;
  continuing: boolean;
  waitingOnThePerson: boolean;
  queueApply: boolean | undefined;
}

export function showApprovalOutcome(
  showToast: ReturnType<typeof useToast>["showToast"],
  result: ApprovalResult,
  details: ApprovalOutcomeDetails,
) {
  const {
    approved,
    failures,
    titles,
    queueError,
    queuedCount,
    skippedAggressive,
  } = result;
  const { ticked, jobTitle, continuing, waitingOnThePerson, queueApply } =
    details;
  const singleOpenJob = approved.length === 1 && !ticked;
  const approvedName = singleOpenJob
    ? (jobTitle ?? "the resume")
    : plural(approved.length, "resume");
  if (failures.size > 0) {
    const [first, message] = failures.entries().next().value!;
    showToast({
      id: "shortlisted-approve",
      title: `Approved ${plural(approved.length, "resume")}, ${failures.size} failed`,
      description: `${titles.get(first) ?? `Job ${first}`}: ${message}`,
      tone: "warning",
    });
  } else if (approved.length > 0) {
    if (queueError) {
      showToast({
        id: "shortlisted-approve",
        title: `Approved ${approvedName}, but couldn’t queue Apply`,
        description: queueError,
        tone: "warning",
      });
    } else if (continuing) {
      showToast({
        id: "shortlisted-approve",
        title: `Approved ${jobTitle ?? "the resume"}`,
        description: waitingOnThePerson
          ? "Your application is still in Needs you. Finish the remaining steps there."
          : "Your application can continue with the approved file.",
        tone: "success",
      });
    } else if (queueApply && queuedCount > 0) {
      showToast({
        id: "shortlisted-approve",
        title: singleOpenJob
          ? `Approved & applying to ${jobTitle ?? "the job"}`
          : `Approved & applying to ${plural(queuedCount, "job")}`,
        description: "Follow progress in Applications.",
        tone: "success",
      });
    } else if (queueApply) {
      showToast({
        id: "shortlisted-approve",
        title: singleOpenJob
          ? `Approved ${jobTitle ?? "the resume"}, but Apply skipped it`
          : `Approved ${plural(approved.length, "resume")}, but Apply skipped them`,
        description: "Check the notice above or retry from Approved.",
        tone: "warning",
      });
    } else {
      showToast({
        id: "shortlisted-approve",
        title: `Approved ${approvedName}`,
        description:
          skippedAggressive > 0
            ? `${plural(skippedAggressive, "Aggressive resume")} stayed in To review for individual review.`
            : singleOpenJob
              ? "It stays open here and moves to Approved when you open the next job (J)."
              : "They wait in Approved. Apply works from either tab.",
        tone: "success",
      });
    }
  }
}
