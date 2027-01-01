import {
  isVerificationMailboxUrl,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";
import type { ApplyAgentResult } from "../types";
import type { ApplyFormObservation } from "../../page/page-types";
import type { AuxiliaryTabFormState } from "./review-form";

const SESSION_SUBSTEP_PATH_RE =
  /\/apply\/(?:cv|resume|upload|documents?|questions?|profile|personal|experience|education|review|summary|confirm|verify|submit|step(?:[-_/]?\d+)?)(?:\/|$)|\/verify\/?$/iu;

const WEBMAIL_ROUTE_PATH_RE =
  /(?:^|\/)(?:compose|inbox|webmail|mail|mailboxes?|owa|zimbra|roundcube|squirrelmail|fastmail|protonmail)(?:\/|$)/iu;

const EMAIL_COMPOSE_FIELD_LABEL_RE =
  /^(?:to|cc|bcc|from|reply[- ]?to|recipients?|(?:add\s+a\s+)?subject(?:\s+line)?|message(?:\s+body)?|body|email\s+body|(?:type|write|enter)\s+(?:your\s+)?(?:message|email)(?:\s+here)?|compose(?:\s+(?:email|message))?)$/iu;

const APPLICANT_IDENTITY_OR_ROLE_FIELD_RE =
  /\b(?:first\s+name|last\s+name|full\s+name|surname|given\s+name|family\s+name|email(?:\s+address)?|e-mail|phone(?:\s+number)?|mobile|telephone|linkedin|github|portfolio|resume|curriculum\s+vitae|\bcv\b|work\s+authorization|sponsorship|salary|compensation|notice\s+period|years?\s+of\s+experience|current\s+location|country\s+of\s+residence)\b/iu;

function cleanLeafLabel(label: string): string {
  const leaf =
    label
      .split(/\s+—\s+/u)
      .at(-1)
      ?.trim() ?? label.trim();
  return leaf.replace(/[\s*:?!.…]+$/gu, "").trim();
}

function isEmailComposeLabel(label: string): boolean {
  const cleaned = cleanLeafLabel(label);
  return Boolean(cleaned && EMAIL_COMPOSE_FIELD_LABEL_RE.test(cleaned));
}

/**
 * True when a URL looks like a webmail/mailbox surface (either a recognized
 * mailbox host or a custom-domain `/compose`, `/inbox`, `/webmail`, `/owa` route).
 */
function isLikelyWebmailUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  if (isVerificationMailboxUrl(rawUrl)) return true;
  const parsed = URL.parse(rawUrl);
  if (!parsed) return false;
  return (
    WEBMAIL_ROUTE_PATH_RE.test(parsed.pathname) ||
    /^#(?:inbox|compose|sent|drafts)(?:[/?]|$)/iu.test(parsed.hash)
  );
}

/**
 * True when the observed page controls look like an email compose window
 * (e.g. `To`/`Recipients`/`Cc`/`Bcc` or `Subject`/`Add a subject` paired with
 * a message body control, even on an unknown custom-domain webmail host).
 */
function isLikelyEmailComposeObservation(
  observation: ApplyFormObservation | null | undefined,
): boolean {
  if (!observation) return false;
  const labels = observation.controls
    .filter((control) => control.visible && !control.disabled)
    .map((control) =>
      cleanLeafLabel(control.label || control.placeholder || ""),
    );
  const hasRecipient = labels.some((label) =>
    /^(?:to|cc|bcc|recipients?)$/iu.test(label),
  );
  const hasSubject = labels.some((label) =>
    /^(?:add\s+a\s+)?subject(?:\s+line)?$/iu.test(label),
  );
  const hasMessageBody = labels.some((label) =>
    /^(?:message(?:\s+body)?|body|email\s+body|(?:type|write|enter)\s+(?:your\s+)?(?:message|email)(?:\s+here)?|compose(?:\s+(?:email|message))?)$/iu.test(
      label,
    ),
  );
  return (
    (hasRecipient && (hasSubject || hasMessageBody)) ||
    (hasSubject && hasMessageBody)
  );
}

/**
 * True when an unbound non-private auxiliary tab holds genuine employer
 * application form work (e.g. a careers/ATS form opened via `open_tab` after
 * hitting an aggregator paywall), rather than a custom-domain webmail compose
 * window.
 */
export function hasApplicantEmployerFormWork(
  observation: ApplyFormObservation | null | undefined,
  tabState: AuxiliaryTabFormState | undefined,
  options?: { hasUploadedAttachment?: boolean | undefined },
): boolean {
  if (!observation?.url || !tabState) return false;
  const parsed = URL.parse(observation.url);
  if (!parsed || !["http:", "https:"].includes(parsed.protocol)) return false;
  if (isLikelyWebmailUrl(observation.url)) return false;
  if (isLikelyEmailComposeObservation(observation)) return false;

  const allEntries = [...tabState.filled, ...tabState.reviewFilled.values()];
  // If any filled/observed entry on this unbound tab is an email compose header
  // (e.g. Subject / To / Message body), treat the tab as webmail, not an ATS.
  if (allEntries.some((entry) => isEmailComposeLabel(entry.label))) {
    return false;
  }

  const hasApplicantSignal = (
    entry: ApplyAgentResult["filled"][number],
  ): boolean =>
    entry.questionKind !== "other" ||
    entry.answer.sourceId.startsWith("profile.") ||
    entry.answer.sourceId.startsWith("answerLibrary.") ||
    entry.answer.sourceId.startsWith("contactFacts.") ||
    entry.answer.sourceId.startsWith("phoneFacts.") ||
    entry.answer.sourceId.startsWith("postalAddress.") ||
    entry.answer.sourceId.startsWith("location.") ||
    entry.answer.sourceId.startsWith("preferences.") ||
    APPLICANT_IDENTITY_OR_ROLE_FIELD_RE.test(cleanLeafLabel(entry.label));

  if (allEntries.some(hasApplicantSignal)) return true;
  if (options?.hasUploadedAttachment) return true;
  return false;
}

export function isSessionSubStepUrl(url: string): boolean {
  const parsed = URL.parse(url);
  return Boolean(parsed && SESSION_SUBSTEP_PATH_RE.test(parsed.pathname));
}

function addNonMailboxUrlAndOrigin(
  target: Set<string>,
  rawUrl: string | null | undefined,
): void {
  const cleaned = sanitizeRecordedUrl(rawUrl);
  if (!cleaned || isVerificationMailboxUrl(cleaned)) return;
  const parsed = URL.parse(cleaned);
  if (!parsed) return;
  target.add(parsed.origin);
  target.add(`${parsed.origin}${parsed.pathname}`);
}

export function collectObservedEmployerUrls(
  target: Set<string>,
  input: {
    observation?: ApplyFormObservation | null | undefined;
    urls?: readonly (string | null | undefined)[] | undefined;
    texts?: readonly (string | null | undefined)[] | undefined;
  },
): void {
  for (const raw of input.urls ?? []) {
    addNonMailboxUrlAndOrigin(target, raw);
  }
  const obs = input.observation;
  if (obs) {
    addNonMailboxUrlAndOrigin(target, obs.url);
    for (const link of obs.links) addNonMailboxUrlAndOrigin(target, link.href);
    for (const tab of obs.openedTabs)
      addNonMailboxUrlAndOrigin(target, tab.url);
    const body = obs.bodyTextForQuestions ?? obs.bodyTextExcerpt;
    if (body) {
      for (const match of body.match(/https?:\/\/[^\s"'<>\\`)\]]+/giu) ?? []) {
        addNonMailboxUrlAndOrigin(target, match);
      }
    }
  }
  for (const text of input.texts ?? []) {
    if (!text) continue;
    for (const match of text.match(/https?:\/\/[^\s"'<>\\`)\]]+/giu) ?? []) {
      addNonMailboxUrlAndOrigin(target, match);
    }
  }
}

export function isKnownEmployerUrl(
  observedUrls: ReadonlySet<string>,
  rawUrl: string | null | undefined,
): boolean {
  const cleaned = sanitizeRecordedUrl(rawUrl);
  if (!cleaned || isVerificationMailboxUrl(cleaned)) return false;
  const parsed = URL.parse(cleaned);
  if (!parsed) return false;
  return (
    observedUrls.has(parsed.origin) ||
    observedUrls.has(`${parsed.origin}${parsed.pathname}`)
  );
}
