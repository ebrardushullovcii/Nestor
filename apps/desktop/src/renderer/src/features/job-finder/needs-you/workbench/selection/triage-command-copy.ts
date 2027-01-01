import type {
  NeedsYouTriageCommandOutput,
  NeedsYouTriageItem,
} from "@nestor/contracts";
import { plural, shortItem } from "../../../shared/triage-format";

// An Undo can resurface after several later saves. Only report what this
// edit did. The cards and AnswerProgress show what still needs attention.
/** What "Re-check with current profile" did, in one line. */
export function recheckLine(
  r: NeedsYouTriageCommandOutput<"recheck_needs_you">,
): string {
  if (r.applyStartError)
    return `Saved. Apply couldn’t start. ${r.applyStartError}`;
  if (!r.resolved && !r.rechecking && !r.waiting)
    return "No questions were answered or queued for a recheck.";
  return [
    r.resolved
      ? `${plural(r.resolved, "question", "questions")} answered from your saved answers.`
      : "",
    r.rechecking
      ? `${plural(r.rechecking, "application", "applications")} will read your Profile again.`
      : "",
    r.queued
      ? `${plural(r.queued, "application queued", "applications queued")} to continue.`
      : "",
    r.waiting
      ? `${plural(r.waiting, "application is", "applications are")} still waiting on another step before the recheck.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** What "Stop older applications" did, in one line. Nothing is ever sent. */
export function stopLine(
  r: NeedsYouTriageCommandOutput<"skip_needs_you">,
): string {
  if (r.skipped)
    return `Stopped ${plural(r.skipped, "older application", "older applications")}. Nothing was sent.`;
  if (r.closedItems)
    return `Closed ${plural(r.closedItems, "older item", "older items")}.`;
  return "Nothing stopped: these applications are running, checking in the background, or waiting for a sent form’s proof.";
}

export function answerReceipt(
  result: NeedsYouTriageCommandOutput<"answer_needs_you_group">,
  task: NeedsYouTriageItem["task"],
  roles: NeedsYouTriageItem["applications"],
) {
  const destination =
    roles.length === 1
      ? [roles[0]!.company, roles[0]!.title].filter(Boolean).join(" · ")
      : roles[0]?.company;
  return {
    title: [
      !result.resolved && result.leftOpen.length
        ? "Saved for recheck. No question was answered."
        : result.savedToProfile
          ? "Saved to Profile."
          : "Saved.",
      result.queued
        ? `${plural(result.queued, "application queued", "applications queued")}.`
        : "",
      result.rechecking
        ? `Nestor scheduled ${plural(result.rechecking, "application", "applications")} for another check.`
        : result.leftOpen.length
          ? `This answer didn’t cover ${plural(result.leftOpen.length, "item", "items")}.`
          : "",
    ]
      .filter(Boolean)
      .join(" "),
    description: [shortItem(task), destination].filter(Boolean).join(" · "),
  };
}
