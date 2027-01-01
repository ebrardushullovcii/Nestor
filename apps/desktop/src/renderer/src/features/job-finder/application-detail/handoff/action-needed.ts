import {
  isEligibilityConflictConfirmKey,
  type NeedsYouTask,
} from "@nestor/contracts";
import { CONFIRM_STEP_DONE_ACTION } from "../../shared/navigation/job-finder-browser-handoff-copy";
import { cleanFormLabel } from "../record/answer-sheet";
import { hostOf } from "./action-needed-links";

/**
 * The one line a handoff leads with, in Needs you and on the application:
 * "ACTION NEEDED — <site>: <what to do>. Done so far: <…>. Sent: <…>."
 *
 * Every part says only what a record supports. A filled form is not a send,
 * and no send recorded is not proof the site saved nothing, so the sent part
 * never claims either from the absence of a receipt.
 */
export interface ActionNeeded {
  site: string;
  /** Whole sentences: the exact control, fact or review the person owns. */
  action: string;
  /** Null while the application's record is still loading. */
  done: string | null;
  sent: string | null;
}

/** The parts of a Needs you item the line reads. */
type ActionNeededTask = Pick<
  NeedsYouTask,
  "kind" | "prompt" | "input" | "scope"
> &
  Partial<Pick<NeedsYouTask, "key" | "askReason" | "blockedUrl" | "pageUrl">>;

const STEP_PROMPT = /^Press (.+) on the site, then continue$/u;

const UPLOAD_PROMPT = /^(.+) — upload (failed|not confirmed)$/u;

const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>)]+/giu;

/**
 * Text from a run or a page, safe to lead with: one line, and any address in
 * it cut to its host, so no sign-in path or query reaches the screen.
 */
function plain(text: string): string {
  return text
    .replace(URL_IN_TEXT, (url) => hostOf(url) ?? "the site")
    .replace(/\s+/gu, " ")
    .trim();
}

/** A clause as a sentence: capitalised and ended once. */
function sentence(text: string): string {
  const value = plain(text);
  if (!value) return "";
  const lead = value[0]!.toUpperCase() + value.slice(1);
  return /[.!?]$/u.test(lead) ? lead : `${lead}.`;
}

function quoted(prompt: string): string {
  const cleaned = cleanFormLabel(plain(prompt).replace(/^[“"]|[”"]$/gu, ""));
  return `“${cleaned}”`;
}

/**
 * What the person has to do for one item, naming the form's own control or
 * the exact question. `accessDetail` is the run's recorded reason for a site
 * step (such as which access a sign-in provider asks for); it is shown as
 * recorded and never guessed from the provider's name.
 */
export function taskAction(
  task: ActionNeededTask,
  options: TaskActionOptions = {},
): string {
  const prompt = task.prompt ?? "";
  const here = options.onApplication ? " in Needs you" : " here";
  const accessDetail = options.accessDetail ?? null;
  if (task.blockedUrl)
    return options.unconfirmedSend
      ? "The site blocked Nestor’s browser. Check whether the application was received before sending again."
      : "The site blocked Nestor’s browser. Open the job in your own browser to continue.";
  if (task.kind === "question")
    return questionAction(task, options, prompt, here);
  return siteAction(task, options, { prompt, here, accessDetail });
}

function siteAction(
  task: ActionNeededTask,
  options: TaskActionOptions,
  {
    prompt,
    here,
    accessDetail,
  }: { prompt: string; here: string; accessDetail: string | null },
) {
  const summary =
    task.kind === "captcha"
      ? "Complete the CAPTCHA in the browser"
      : task.kind === "mfa"
        ? "Enter the verification code in the browser"
        : task.kind === "sign_in"
          ? "Sign in on the site in the browser"
          : "Finish this step on the site in the browser";
  if (options.promptInBody) {
    const detail = accessDetail ? sentence(accessDetail) : "";
    if (detail && detail !== sentence(prompt))
      return `${summary}. ${detail} Then press “${CONFIRM_STEP_DONE_ACTION}”${options.onApplication ? here : ""}.`;
    return `${summary}, then press “${CONFIRM_STEP_DONE_ACTION}”${options.onApplication ? here : ""}.`;
  }
  const reason = [sentence(prompt), accessDetail ? sentence(accessDetail) : ""]
    .filter((part, index, parts) => part && parts.indexOf(part) === index)
    .join(" ");
  const fallback =
    task.kind === "captcha"
      ? "Complete the CAPTCHA in the browser."
      : task.kind === "mfa"
        ? "Enter the verification code in the browser."
        : "Finish this step on the site in the browser.";
  return `${reason || fallback} Then press “${CONFIRM_STEP_DONE_ACTION}”${options.onApplication ? here : ""}.`;
}

export { hostOf, actionSite, captchaFormUrl } from "./action-needed-links";
export {
  doneSoFar,
  sentStatus,
  formatSentClause,
} from "./application-handoff-progress";

interface TaskActionOptions {
  /** The line sits on the application, not in Needs you beside the item. */
  onApplication?: boolean;
  /** The full handoff prompt is already shown directly below this line. */
  promptInBody?: boolean;
  accessDetail?: string | null;
  unconfirmedSend?: boolean;
}

function questionAction(
  task: ActionNeededTask,
  options: TaskActionOptions,
  prompt: string,
  here: string,
) {
  if (
    task.askReason?.eligibilityConflict ||
    (task.key && isEligibilityConflictConfirmKey(task.key))
  ) {
    const requirement = task.askReason?.eligibilityConflict?.requirement;
    const detail = requirement ? ` ${sentence(requirement)}` : "";
    return `Decide whether to apply anyway${here}.${detail}`;
  }
  const step = STEP_PROMPT.exec(prompt);
  // Nestor already pressed it once and the page did not confirm the step.
  if (step && task.askReason?.check === "step_not_confirmed")
    return `${sentence(task.askReason.detail)} Then press “I pressed it, continue”${here}.`;
  if (step)
    return `Press ${plain(step[1]!)} on the form yourself, then press “I pressed it, continue”${here}.`;
  const upload = UPLOAD_PROMPT.exec(prompt);
  if (upload)
    return `Attach the file for ${plain(upload[1]!)} on the form; the upload ${upload[2] === "failed" ? "failed" : "was not confirmed"}.`;
  return answerAction(task, options, prompt, here);
}

function answerAction(
  task: ActionNeededTask,
  options: TaskActionOptions,
  prompt: string,
  here: string,
) {
  if (!plain(prompt))
    return options.onApplication
      ? "Open its item in Needs you to see the question."
      : "Answer the question below.";
  // A read or model failure is Nestor's, not a gap in the person's facts.
  if (task.askReason?.check === "question_classification")
    return `Nestor could not read the question ${quoted(prompt)}. This is a Nestor problem, not missing information. Press “Open application” to check the form; you do not need to enter saved facts again.`;
  if (task.input === "file")
    return options.promptInBody
      ? "Choose the file below."
      : `Choose the file for ${quoted(prompt)}${options.onApplication ? here : ""}.`;
  if (options.promptInBody) return "Answer the question below.";
  return `Give your answer to ${quoted(prompt)}${options.onApplication ? here : ""}.`;
}
