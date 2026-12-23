/** Words no sentence stops on, whatever mark the recognizer put behind them. */
const dangling =
  /(?:[,\u2014\u2026]|\.{3}|\b(?:and|or|but|so|then|because|if|when|where|which|whose|whether|how|the|a|an|my|your|our|their|is|are|was|were|have|has|like|um+|uh+|ah|er|(?:would|could|can|do|did|should|will) (?:you|we|i|it|they)|(?:how|what|why|when|where|whether|if|because) (?:you|we|i|they)))[\s.?!]*$/i;
/** These can end a question ("What are you looking for?") but not a statement. */
const openPreposition =
  /\b(?:with|of|for|to|in|on|at|by|from|about|than|into|between)[.\s]*$/i;
/** "When you review code" leads somewhere; "When do you review code?" is whole. */
const openClause =
  /^(?:(?:and|so|but|okay|ok|well|um+|uh+)[, ]+)*(?:when|if|while|after|once|before|whenever) (?:you|we|they|i|someone|your|our|the|a|an)\b(?:[ ][\w\u2019'-]+){0,6}[.\s]*$/i;
/** "Can you walk me through how you would design": what, comes next. */
const missingObject =
  /^(?:(?:.*\bhow you would|how (?:would|could|do|can) you|(?:can|could|would) you)\s+)?(?:please\s+)?(?:design|implement|describe|explain|handle|build|solve|compare|debug|optimize|write|test|prevent|walk me through|tell me about)[.?!…]*$/i;
/** Question words that ask. "When I started" and "What we do is" tell. */
const asks =
  "(?:what|how|who|why|where|when|which)(?! (?:we|i|they|it|our|my|the|you|a|an|means)\\b)";
const requestStart =
  "(?:(?:and|so|but|okay|ok|now|then|well|maybe|please|um+|uh+)[, ]+)*(?:" +
  asks +
  "|would|could|can|do|does|did|is|are|have you|tell me|describe|explain|compare|walk me|design|write|implement|solve|show me|give me|find|i(?:[\u2019']?d| would) (?:love|like) (?:to (?:hear|know|understand|see how)|you to)|i(?:[\u2019']m| am) curious|i(?:[\u2019']m| am| was) wondering|you (?:could|can) (?:start|begin|tell|walk|explain|describe))\\b";
const startsRequest = new RegExp("^" + requestStart, "i");
const request = new RegExp("\\?\\s*$|(?:^|[.?!,:]\\s+)" + requestStart, "i");

/** More words must follow, however long the pause. */
export const leftOpen = (text: string) =>
  [dangling, openPreposition, openClause, missingObject].some((cue) =>
    cue.test(text.trim()),
  );

const sentenceEnd = /[.?!]\s+(?=\S)/g;
/** What was whole before the sentence they broke off. */
export function wholeBefore(text: string) {
  const end = [...text.matchAll(sentenceEnd)].at(-1)?.index;
  const whole = end === undefined ? "" : text.slice(0, end + 1);
  return leftOpen(whole) ? "" : whole;
}
/** "What is a queue? And how would you" already asks something. */
export const asksBefore = (text: string) =>
  soundsLikeRequest(wholeBefore(text));

export const soundsLikeRequest = (text: string) => request.test(text.trim());
export const beginsRequest = (text: string) => startsRequest.test(text.trim());

/**
 * How long a silence ends what they were saying. A finished question goes
 * fast, a sentence that stops mid-way gets thinking time, and anything else
 * waits a little because the question often follows it.
 */
export function phraseEndMs(text: string) {
  if (leftOpen(text)) return 2000;
  return soundsLikeRequest(text) ? 500 : 1200;
}
