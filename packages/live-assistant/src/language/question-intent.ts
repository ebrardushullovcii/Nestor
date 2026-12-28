import {
  asksBefore,
  beginsRequest,
  leftOpen,
  needsCompletion,
  soundsLikeRequest,
} from "./phrase-end";
import type { Intent, Utterance } from "./speech";

const reference =
  /\b(?:look at (?:this|(?:the|my|your) (?:(?:shared )?screen|chart|code|diagram|slide|example))|(?:on|from) (?:the|my|your|this) (?:shared )?screen|(?:this|that|(?:these|those)(?: (?:two|three|four|five|six|[2-6]))?|the following) (?:function|diagram|chart|slide|graph|snippet|query|screenshot|error|code|table|image|puzzle|task|exercise|files?|folders?|problem|challenge|test case)|(?:shown|visible) (?:here|above|below)|what (?:can|do) you see here|what[’']?s wrong (?:here|with this))\b/i;
const demand =
  /^(?:(?:and|also|but|so)\s+)?(?:assuming|assume|let[’']?s (?:say|assume)|given that|without |it (?:must|should|needs)|we (?:need|want)|one (?:more|other) (?:requirement|constraint)|specifically|for example|i mean|in other words)\b/i;
/** Behind an answer, "That makes sense." and "We have ten minutes left." ask for nothing. */
const relative =
  /^(?:(?:and|also|but|so)\s+)?(?:with|where|which|that|we have) \b/i;
/** A piece of a sentence, which only makes sense behind the one before it. */
const fragment =
  /^(?:from|for|in|on|at|by|to|using|like|especially|including|when|if|(?!some|any|every|noth)\w+ing (?:with|on|in|at|for|to|a|an|the|your|it))\b(?:[ ][\w\u2019'-]+){1,5}[.\s]*$/i;
const reaction =
  "(?:thanks|thank you|nice|okay|ok|alright|all right|right|yes|yeah|no|good|great|excellent|cool|perfect|exactly|interesting|i see|got it|sounds good|that makes sense|sure|hello|hi|mm[ -]?hmm|take your time|no rush|no worries)\\b";
const filler = new RegExp(`^(?:${reaction}[.!, ]*)+$`, "i");
const opening = new RegExp(`^(?:${reaction}[, ]*)+[.!]+ `, "i");

// While their screen is up, "these five questions" or "what I highlighted"
// points at it. The same words mean nothing visual on an ordinary call, and
// "this question" usually introduces a spoken one.
const sharedReference =
  /\b(?:these(?: [\w’'-]+){0,4} (?:questions?|items?|points?|options?|answers?|lines?|steps?|requirements?|examples?|sections?|paragraphs?|bullets?|numbers?|results?|logs?|tests?)|this (?:page|document|text|paragraph|section|sentence|list|line|method|class|component|schema|design|layout|output)|(?:questions?|items?|points?|parts?|lines?|text|code|ones?)(?: right| over| down| up)? here|(?:that|which|what|text|code|parts?|questions?|ones?|lines?) (?:I|we)(?:[’']ve| have)?(?: just)? (?:highlighted|selected|marked|underlined|circled|pasted|opened)|the (?:highlighted|selected|marked|underlined|circled))\b/i;
const announcement =
  /\b(?:shar(?:e|ing)|present(?:ing)?)(?: you)?(?: my| the| this| a)? (?:entire |whole )?(?:screen|window|tab|slides?|desktop|code|editor|ide|browser)\b/i;

/** "I'd be interested in how you test." "So talk me through that." */
const invitation =
  /\b(?:i|we)(?:[’']d|[’']m|[’']re)?(?: [\w’']+){0,4} (?:hear|know|understand|learn|sense|interested|curious|keen|wonder(?:ing)?)\b|(?:^|[.,:] )(?:(?:so|and|okay|now|then|next|maybe|let[’']s|please)[, ]+)*(?:(?:take|give|walk|show|run|talk) (?:me|us)\b|(?:talk|hear) (?:about|through|how|what|your)\b)/i;
/**
 * Likely a question that only the check can confirm. It decides nothing, only
 * whether the answer is asked for meanwhile: of 410 made-up interviewer lines
 * it was wrong about 3.
 */
export const invites = (text: string) => invitation.test(text);

/** A correction may change the task. Draft it alongside the Background check,
 * which still decides whether the words actually belong together. */
const correction =
  /^(?:(?:sorry|actually|no|rather)[, ]+)*(?:i (?:mean|meant)|let me rephrase|make that)\b/i;
export const isCorrection = (text: string) => correction.test(text);
export const possibleExtension = (text: string) =>
  (isCorrection(text) ||
    /^(?:for|with|using|including|especially|given|assuming|without)\s/i.test(
      text,
    )) &&
  !leftOpen(text);

export const isSmallTalk = (text: string) => filler.test(text.trim());
/** What comes behind "Okay, great." */
const behindFiller = (text: string) => text.trim().replace(opening, "");
/** It says what the answer has to follow. */
export const demands = (text: string) => demand.test(behindFiller(text));
/** "Thanks. Our team did that last year." Without a check it is taken for a remark. */
function remarks(text: string) {
  const more = behindFiller(text);
  const asks = demands(text) || soundsLikeRequest(more);
  return more !== text.trim() && !asks;
}
/** It begins as an answer to what was said, and asks nothing after that. */
export const reacts = (text: string) => isSmallTalk(text) || remarks(text);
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
  (demand.test(text) ||
    relative.test(text) ||
    fragment.test(text) ||
    leftOpen(previous));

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
    setupLead.test(text) &&
    !request &&
    (incomplete || cue.kind !== "continue")
  )
    return { kind: "wait", visual: cue.visual };
  if (!previous || !incomplete || cue.kind === "wait") return cue;
  return {
    kind: finishPending(previous.text, text, request),
    visual: cue.visual,
  };
}

/**
 * Whether the local decision is clear enough to skip the Background check.
 * "Let's say a customer calls" could introduce a new task or constrain the last one.
 */
export function plainRequest(
  { kind }: Intent,
  { text, unclear, mixed, rest }: Utterance,
  open: boolean,
) {
  // Its beginning was asked already, and only a check can tell a remark behind that.
  if (rest?.asked) return isSmallTalk(text) || !remarks(text);
  if (unclear || mixed) return false;
  // Only an entire acknowledgment can skip the check. A request after
  // “Yeah, but …” still goes through the normal question path.
  if (kind === "ignore") return isSmallTalk(text);
  // A previous example in the call can make an unfinished request sound
  // answerable to the model. Wait for the speaker to supply the event.
  if (kind === "wait") return needsCompletion(text) || asksBefore(text);
  if (kind === "continue") return open && !setupLead.test(text.trim());
  // A reported question may only be background. Let the check decide
  // whether the interviewer also asked the person to do something.
  return beginsRequest(text) || !/\b(?:asked|asks)\b/i.test(text);
}

export function closingInvitation(text: string) {
  return /\b(?:(?:any|what|have you got|do you have|your)\s+(?:any |other |more |final )*questions? (?:for|to ask) (?:us|me|the team)|(?:anything|what)(?: else)? (?:you(?:'d| would) like|would you like|you want) to (?:ask|know)|(?:do you have |are there )?any (?:last |final )?questions[?？])/iu.test(
    text,
  );
}
