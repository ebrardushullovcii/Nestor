// Preserve the speaker's words in the checklist. Ambiguous phrasing is
// handled by the answer model, never split into separate automatic requests.
export function questionParts(text: string) {
  if (
    !text.includes("?") &&
    !text.includes("？") &&
    !/\b(?:and|also)\b/i.test(text)
  )
    return [];
  const clauses = text
    .trim()
    .split(
      /(?<=[?？])\s+|(?:[,;]\s*|\s+)(?:and|also)\s+(?=(?:how|why|what|when|which|where|would|could|can|explain|describe|compare|design|implement|show|give|test)\b)/iu,
    )
    .map((part) => part.trim())
    .filter(Boolean);
  if (clauses.length < 2 || clauses.length > 12) return [];
  const parts = clauses.filter((part) =>
    /([?？]$|^(?:(?:and|also)\s+)?(?:how|why|what|when|which|where|would|could|can|explain|describe|compare|design|implement|show|give|test)\b)/iu.test(
      part,
    ),
  );
  return parts.length > 1 ? parts : [];
}

export function closingInvitation(text: string) {
  return /\b(?:(?:any|what|have you got|do you have|your)\s+(?:any |other |more |final )*questions? (?:for|to ask) (?:us|me|the team)|(?:anything|what)(?: else)? (?:you(?:'d| would) like|would you like|you want) to (?:ask|know)|(?:do you have |are there )?any (?:last |final )?questions[?？])/iu.test(
    text,
  );
}
