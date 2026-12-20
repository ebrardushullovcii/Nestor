import {
  isEligibilityConflictConfirmKey,
  type ApplicationDetails,
  type NeedsYouTask,
} from "@nestor/contracts";
import { CONFIRM_STEP_DONE_ACTION } from "../job-finder/lib/job-finder-browser-handoff-copy";

import { cleanFormLabel } from "./answer-sheet";
import { formProgress } from "./form-progress";
import { receiptCheckedBy } from "./receipt-basis";
import { formatWhen } from "./tracker-format";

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
export type ActionNeededTask = Pick<
  NeedsYouTask,
  "kind" | "prompt" | "input" | "scope"
> &
  Partial<Pick<NeedsYouTask, "key" | "askReason" | "blockedUrl" | "pageUrl">>;

const STEP_PROMPT = /^Press (.+) on the site, then continue$/u;
const UPLOAD_PROMPT = /^(.+) — upload (failed|not confirmed)$/u;
const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>)]+/giu;

/** A site as a person names it: its host, without "www.". */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./u, "") || null;
  } catch {
    return null;
  }
}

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
  options: {
    /** The line sits on the application, not in Needs you beside the item. */
    onApplication?: boolean;
    /** The full handoff prompt is already shown directly below this line. */
    promptInBody?: boolean;
    accessDetail?: string | null;
    unconfirmedSend?: boolean;
  } = {},
): string {
  const prompt = task.prompt ?? "";
  const here = options.onApplication ? " in Needs you" : " here";
  const accessDetail = options.accessDetail ?? null;
  if (task.blockedUrl)
    return options.unconfirmedSend
      ? "The site blocked Nestor’s browser. Check whether the application was received before sending again."
      : "The site blocked Nestor’s browser. Open the job in your own browser to continue.";
  if (task.kind === "question") {
    if (task.askReason?.eligibilityConflict || (task.key && isEligibilityConflictConfirmKey(task.key))) {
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

/** Questions belong to the employer. Browser steps belong to the site. */
export function actionSite(
  task:
    | (Pick<ActionNeededTask, "scope"> &
        Partial<Pick<ActionNeededTask, "kind" | "pageUrl" | "blockedUrl">>)
    | null,
  applications: readonly { company: string }[],
): string {
  // Read defensively: a partial record must not take the pane down.
  const origin = task?.scope?.siteOrigin || task?.pageUrl || task?.blockedUrl;
  const host = origin ? hostOf(origin) : null;
  const [first] = applications;
  if (host && (task?.kind !== "question" || task.blockedUrl)) return host;
  if (!first?.company.trim()) return host ?? "this application";
  const more = applications.length - 1;
  return more > 0 ? `${first.company} and ${more} more` : first.company;
}

const SECRET_QUERY_PARAM =
  /^(?:\w*[_-]?(?:token|secret|password|passwd|pwd|jwt|apikey|api[_-]?key|auth|signature|sig|session(?:[_-]?id)?|credential|cookie|csrf|xsrf|nonce|otp|passcode|pin|ticket|hash|policy|key[_-]?pair[_-]?id|expires|access[_-]?key|client[_-]?secret)|__?cf_chl_\w*|code|key|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|googleaccessid|activation\w*|verification\w*|verify\w*|confirm\w*|reset\w*|magic\w*|invit\w*)$/iu;

const JWT_PARAM_VALUE =
  /^eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}$/u;

const UUID_PARAM_VALUE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

function isOpaqueSecretParamValue(value: string): boolean {
  const trimmed = value.trim();
  if (JWT_PARAM_VALUE.test(trimmed)) return true;
  if (trimmed.length < 32 || UUID_PARAM_VALUE.test(trimmed)) return false;
  if (
    !/^[A-Za-z0-9._~+/=-]+$/u.test(trimmed) ||
    !/[a-z]/u.test(trimmed) ||
    !/[A-Z]/u.test(trimmed) ||
    !/\d/u.test(trimmed)
  ) {
    return false;
  }
  const charClass = (c: string) => (c >= "a" ? 0 : c >= "A" ? 1 : 2);
  let pairs = 0;
  let changes = 0;
  for (const run of trimmed.split(/[^A-Za-z0-9]+/u)) {
    if (run.length < 2) continue;
    for (let i = 1; i < run.length; i += 1) {
      pairs += 1;
      if (charClass(run.charAt(i)) !== charClass(run.charAt(i - 1))) {
        changes += 1;
      }
    }
  }
  return pairs >= 24 && changes / pairs >= 0.35;
}

function parseWebUrl(url: string | null | undefined): URL | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function safeWebUrl(url: string | null | undefined): string | null {
  const parsed = parseWebUrl(url);
  if (!parsed) return null;
  parsed.username = "";
  parsed.password = "";
  parsed.hash = "";
  const entries = [...parsed.searchParams.entries()];
  const safeEntries: [string, string][] = [];
  let changed = false;
  for (const [name, value] of entries) {
    if (
      SECRET_QUERY_PARAM.test(name.trim()) ||
      isOpaqueSecretParamValue(value)
    ) {
      changed = true;
      continue;
    }
    safeEntries.push([name, value]);
  }
  if (changed) {
    for (const key of new Set(entries.map(([name]) => name))) {
      parsed.searchParams.delete(key);
    }
    for (const [name, value] of safeEntries) {
      parsed.searchParams.append(name, value);
    }
  }
  return parsed.toString();
}

function hasSpecificPathOrQuery(url: string): boolean {
  const parsed = parseWebUrl(url);
  return Boolean(parsed && (parsed.pathname !== "/" || parsed.search));
}

/**
 * Full employer form URL for an in-Nestor CAPTCHA card: prefers the task's
 * recorded `pageUrl`, falls back to the waiting application's same-origin
 * `reviewCard.pageUrl` (covering cards saved before `pageUrl` was persisted on
 * CAPTCHA tasks), and finally `scope.siteOrigin`.
 */
export function captchaFormUrl(
  task: Pick<ActionNeededTask, "kind" | "scope" | "pageUrl">,
  record?: ApplicationDetails | null,
): string | null {
  if (task.kind !== "captcha") return null;
  const recorded = safeWebUrl(task.pageUrl);
  const rawOrigin = task.scope.siteOrigin.trim();
  const parsedOrigin = parseWebUrl(rawOrigin);
  const expectedOrigin = parsedOrigin?.origin ?? null;
  const reviewUrl = safeWebUrl(record?.reviewCard?.pageUrl);
  const sameOriginReview =
    reviewUrl &&
    (!expectedOrigin || parseWebUrl(reviewUrl)?.origin === expectedOrigin)
      ? reviewUrl
      : null;
  if (recorded && (hasSpecificPathOrQuery(recorded) || !sameOriginReview)) {
    return recorded;
  }
  if (sameOriginReview) return sameOriginReview;
  if (recorded) return recorded;
  return parsedOrigin ? rawOrigin : null;
}

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** What the run recorded putting on the form; nothing it only selected. */
export function doneSoFar(details: ApplicationDetails): string {
  const { reviewCard: card, earlierSendForm } = details;
  if (
    earlierSendForm &&
    (earlierSendForm.filledFieldCount > 0 ||
      earlierSendForm.attachedFileNames.length > 0)
  ) {
    const { filledFieldCount, attachedFileNames } = earlierSendForm;
    const parts = [
      filledFieldCount > 0
        ? `filled ${plural(filledFieldCount, "field", "fields")}`
        : null,
      attachedFileNames.length > 0
        ? `had ${[...new Set(attachedFileNames)].join(", ")} on the form`
        : null,
    ].filter(Boolean);
    return `the attempt that pressed Send ${parts.join(" and ")}.`;
  }
  if (!card) return "nothing is recorded on the form yet.";
  const parts: string[] = [];
  const { answers } = formProgress(card);
  if (answers.length > 0)
    parts.push(`filled ${plural(answers.length, "field", "fields")}`);
  const attached = new Set<string>();
  const retained = new Set<string>();
  for (const file of card.attachments)
    (file.retained ? retained : attached).add(file.fileName);
  if (attached.size) parts.push(`attached ${[...attached].join(", ")}`);
  if (retained.size)
    parts.push(`already on the form: ${[...retained].join(", ")}`);
  if (card.letter) parts.push("added a cover letter");
  return parts.length > 0
    ? `${parts.join(", ")} (${formatWhen(card.preparedAt)}).`
    : "nothing is recorded on the form yet.";
}

/**
 * Whether the application went out, from the send's own receipt. Without
 * one it says no send is recorded, and that what the site saved on its own
 * is not known, unless the browser saw a save.
 */
export function sentStatus(details: ApplicationDetails): string {
  const { application, receipt, reviewCard: card } = details;
  if (
    receipt?.outcome === "submitted" ||
    (!receipt && application.submittedAt)
  ) {
    // Who recorded it, from the receipt's structure: a page note is not the
    // employer's own confirmation.
    const by = receipt ? receiptCheckedBy(receipt) : "recorded";
    const when = receipt?.verifiedAt ?? application.submittedAt;
    return `yes, ${by}${when ? ` ${formatWhen(when)}` : ""}.`;
  }
  if (
    receipt?.outcome === "outcome_uncertain" &&
    receipt.browserAction?.reason === "reopened_for_check"
  )
    // The record that was reopened may have been a page note with no
    // checker, so it is "the earlier record", never a confirmation.
    return "unconfirmed (reopened — the earlier record is in Send history).";
  if (
    receipt?.outcome === "outcome_uncertain" ||
    application.state === "uncertain"
  )
    return "unknown. There’s no confirmation from the employer.";
  if (receipt?.outcome === "not_submitted")
    return `no, the application was not sent${receipt.verifiedAt ? ` (checked ${formatWhen(receipt.verifiedAt)})` : ""}.`;
  if (card?.intermediateSaved)
    return "no application send recorded. The site saved some answers or files while Nestor filled the form.";
  if (card)
    return "no application send recorded. Whether the site saved answers on its own is not verified.";
  return "no application send recorded.";
}

/**
 * Formats the delivery clause for a handoff line without printing a
 * contradictory "Sent: no application send recorded." prefix when nothing was
 * sent.
 */
export function formatSentClause(sent: string): {
  label: string | null;
  text: string;
} {
  if (/^no application send recorded\b/u.test(sent)) {
    return {
      label: null,
      text: `No${sent.slice(2)}`,
    };
  }
  if (/^no, the application was not sent\b/u.test(sent)) {
    return {
      label: null,
      text: `Not sent${sent.slice("no, the application was not sent".length)}`,
    };
  }
  if (/^yes,/u.test(sent)) {
    return { label: "Sent:", text: sent };
  }
  return { label: "Send status:", text: sent };
}

/** The line as plain text, as it reads on screen. */
export function actionNeededText(line: ActionNeeded): string {
  const sentClause = line.sent === null ? null : formatSentClause(line.sent);
  return [
    `Action needed — ${line.site}: ${line.action}`,
    line.done === null ? null : `Done so far: ${line.done}`,
    sentClause === null
      ? null
      : sentClause.label
        ? `${sentClause.label} ${sentClause.text}`
        : sentClause.text,
  ]
    .filter(Boolean)
    .join(" ");
}
