import type { LiveInterview } from "@nestor/contracts";

const NAMES: [LiveInterview, RegExp][] = [
  ["final", /\bfinal\b/i],
  ["technical", /\b(technical|tech|coding|system design|pair programming)\b/i],
  ["behavioral", /\b(behaviou?ral|culture|values)\b/i],
  ["intro", /\b(intro\w*|screen\w*|recruiter|hr|phone)\b/i],
];

/** The call type a scheduled round's own name says; the person can change it. */
export function callType(round: string | null | undefined): LiveInterview {
  const named = NAMES.filter(([, name]) => name.test(round ?? ""));
  const types = named.map(([type]) => type);
  if (types.includes("technical") && types.includes("intro")) return "mixed";
  return types[0] ?? "other";
}
