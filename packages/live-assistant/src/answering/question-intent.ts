import { closingInvitation } from "./question-parts";
import {
  asksBefore,
  beginsRequest,
  leftOpen,
  soundsLikeRequest,
} from "../transcription/phrase-end";
import type { Utterance } from "../transcription/their-phrases";

export type Intent = {
  kind: "new" | "continue" | "ignore" | "wait";
  visual: boolean;
  scope?: "current" | "sequence" | "unfolding" | undefined;
};

const reference =
  /\b(?:look at (?:this|(?:the|my) (?:screen|chart|code|diagram|slide|example))|on (?:the|my|your) screen|(?:this|that|(?:these|those)(?: (?:two|three|four|five|six|[2-6]))?|the following) (?:function|diagram|chart|slide|graph|snippet|query|screenshot|error|code|table|image|puzzle|task|exercise|files?|folders?|problem|challenge|test case)|(?:shown|visible) (?:here|above|below)|what (?:can|do) you see here|what[’']?s wrong (?:here|with this))\b/i;
const addition =
  /^(?:(?:and|also|but|so)\s+)?(?:assuming|assume|let[’']?s (?:say|assume)|given that|with |without |where |which |that |it (?:must|should|needs)|we (?:need|have|want)|one (?:more|other) (?:requirement|constraint)|specifically|for example|i mean|in other words)\b/i;
/** A piece of a sentence, which only makes sense behind the one before it. */
const fragment =
  /^(?:from|for|in|on|at|by|to|using|like|especially|including|when|if|(?!some|any|every|noth)\w+ing (?:with|on|in|at|for|to|a|an|the|your|it))\b(?:[ ][\w\u2019'-]+){1,5}[.\s]*$/i;
const filler =
  /^(?:(?:thanks|thank you|nice|okay|ok|right|yes|yeah|no|great|cool|perfect|interesting|got it|sounds good|sure|hello|hi|mm[ -]?hmm|take your time|no rush|no worries)\b[.!, ]*)+$/i;

// While their screen is up, "these five questions" or "what I highlighted"
// points at it. The same words mean nothing visual on an ordinary call, and
// "this question" usually introduces a spoken one.
const sharedReference =
  /\b(?:these(?: [\w’'-]+){0,4} (?:questions?|items?|points?|options?|answers?|lines?|steps?|requirements?|examples?|sections?|paragraphs?|bullets?|numbers?|results?|logs?|tests?)|this (?:page|document|text|paragraph|section|sentence|list|line|method|class|component|schema|design|layout|output)|(?:questions?|items?|points?|parts?|lines?|text|code|ones?)(?: right| over| down| up)? here|(?:that|which|what|text|code|parts?|questions?|ones?|lines?) (?:I|we)(?:[’']ve| have)?(?: just)? (?:highlighted|selected|marked|underlined|circled|pasted|opened)|the (?:highlighted|selected|marked|underlined|circled))\b/i;
const announcement =
  /\b(?:shar(?:e|ing)|present(?:ing)?)(?: you)?(?: my| the| this| a)? (?:entire |whole )?(?:screen|window|tab|slides?|desktop|code|editor|ide|browser)\b/i;

export const isSmallTalk = (text: string) => filler.test(text.trim());
export const announcesShare = (text: string) => announcement.test(text);

function needsVisual(text: string, sharing: boolean): boolean {
  return (
    (reference.test(text) || (sharing && sharedReference.test(text))) &&
    !/^(?:can you see (?:my|the) screen|(?:i am|i[’']m) sharing (?:my|the) screen)[.?!]*$/i.test(
      text,
    )
  );
}

const linked = (previous: string, text: string) =>
  !beginsRequest(text) &&
  (addition.test(text) || fragment.test(text) || leftOpen(previous));

export function localIntent(
  previous: Utterance | null,
  speech: Utterance,
  sharing = false,
): Intent {
  const text = speech.text.trim();
  if (closingInvitation(text)) return { kind: "new", visual: false };
  const visual = needsVisual(text, sharing);
  if (isSmallTalk(text)) return { kind: "ignore", visual: false };
  if (previous && linked(previous.text, text))
    return { kind: "continue", visual };
  if (leftOpen(text)) return { kind: "wait", visual };
  if (!visual && !soundsLikeRequest(text) && !text.includes("?"))
    return { kind: "ignore", visual };
  return newRequest(text, visual);
}

function newRequest(text: string, visual: boolean): Intent {
  // The latest view answers most questions. Earlier ones go along only when
  // the words point back at them.
  const earlier =
    visual &&
    /\b(?:compare|previous|earlier|before|other|scroll|both|between|these)\b/i.test(
      text,
    );
  return { kind: "new", visual, ...(earlier ? { scope: "sequence" } : {}) };
}

// On a timeout use the same pending topic as the model would see. A setup
// needs a request, whereas a cut-off request can finish with a noun phrase.
const setupLead =
  /^(?:imagine|suppose|assume|assuming|given that|let[’']s (?:say|assume))\b/i;
const missingObject =
  /^(?:(?:how (?:would|could|do|can) you|(?:can|could|would) you)\s+)?(?:please\s+)?(?:design|implement|describe|explain|handle|build|solve|compare|debug|optimize|write|test|prevent|walk me through|tell me about)[.?!…]*$/i;
const resetTopic =
  /^(?:(?:a )?(?:different|new|another|unrelated) question|switching topics|moving on)\b/i;
/** The transcriber may end a setup with a question mark that nobody asked. */
const hasRequest = (text: string) =>
  setupLead.test(text)
    ? soundsLikeRequest(text.replace(/\?\s*$/u, ""))
    : soundsLikeRequest(text) || text.includes("?");

function finishPending(
  previous: string,
  text: string,
  request: boolean,
): Intent["kind"] {
  if (leftOpen(text)) return "wait";
  if (request) return "continue";
  return setupLead.test(previous) || !soundsLikeRequest(previous)
    ? "wait"
    : "continue";
}

export function fallbackIntent(
  previous: Utterance | null,
  speech: Utterance,
  { incomplete, sharing }: { incomplete: boolean; sharing: boolean },
): Intent {
  const cue = localIntent(previous, speech, sharing);
  const text = speech.text.trim();
  if (closingInvitation(text)) return { kind: "new", visual: false };
  if (filler.test(text) || resetTopic.test(text)) return cue;
  const request = hasRequest(text);
  if (
    missingObject.test(text) ||
    (setupLead.test(text) &&
      !request &&
      (incomplete || cue.kind !== "continue"))
  )
    return { kind: "wait", visual: cue.visual };
  if (!previous || !incomplete || cue.kind === "wait") return cue;
  return {
    kind: finishPending(previous.text, text, request),
    visual: cue.visual,
  };
}

/**
 * Plainly a request, so nothing has to confirm it first. "Let's say a customer
 * calls" can be for the question before it or for the next one.
 */
export function plainRequest(
  { kind }: Intent,
  { text, unclear, mixed, rest }: Utterance,
  open: boolean,
) {
  // Its beginning was asked already.
  if (rest?.asked) return true;
  if (unclear || mixed) return false;
  if (kind === "continue") return open && !setupLead.test(text.trim());
  return kind === "new" || (kind === "wait" && asksBefore(text));
}
