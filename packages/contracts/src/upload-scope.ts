/**
 * Source-generic trailing URL path segments representing steps inside a
 * multi-step application form (shared across upload-receipt matching,
 * attachment retention, and confirmed submission invalidation).
 */
export const APPLICATION_TRAILING_STEP_SEGMENTS: ReadonlySet<string> = new Set([
  "apply",
  "applymethods",
  "apply-methods",
  "apply_methods",
  "application",
  "applicationmethods",
  "application-methods",
  "application_methods",
  "applymanually",
  "apply-manually",
  "apply_manually",
  "method",
  "methods",
  "register",
  "registration",
  "signup",
  "sign-up",
  "sign_up",
  "signin",
  "sign-in",
  "sign_in",
  "login",
  "log-in",
  "log_in",
  "account",
  "preview",
  "review",
  "summary",
  "submit",
  "submitted",
  "submit-profile",
  "submit_profile",
  "submitprofile",
  "profile",
  "candidate-profile",
  "candidate_profile",
  "personal",
  "form",
  "resume",
  "cv",
  "upload",
  "parse",
  "import",
  "autofill",
  "document",
  "documents",
  "attachment",
  "attachments",
  "experience",
  "work-history",
  "work_history",
  "background",
  "education",
  "question",
  "questions",
  "questionnaire",
  "screening",
  "details",
  "additional",
  "eeo",
  "voluntary",
  "consent",
  "disclosure",
  "disclosures",
  "acknowledgment",
  "acknowledgments",
  "acknowledgement",
  "acknowledgements",
  "verify",
  "confirm",
  "confirmation",
  "confirmed",
  "complete",
  "completed",
  "success",
  "finish",
  "finished",
  "done",
  "start",
  "new",
]);

/**
 * Normalizes a posting/application pathname by stripping trailing multi-step
 * form segments while keeping at least the leading posting scope segment.
 */
export function normalizedPostingScopeSegments(pathname: string): string[] {
  const segments = pathname.toLowerCase().split("/").filter(Boolean);
  while (
    segments.length > 1 &&
    APPLICATION_TRAILING_STEP_SEGMENTS.has(segments[segments.length - 1] ?? "")
  ) {
    segments.pop();
  }
  return segments;
}

/**
 * True when two HTTP(S) page URLs belong to the same posting/application route
 * scope (same origin and overlapping normalized path segments), or when either
 * side has no recorded URL/path scope.
 */
export function postingScopesOverlap(
  leftPageUrl: string | undefined,
  rightPageUrl: string | undefined,
): boolean {
  if (!leftPageUrl || !rightPageUrl) return true;
  const leftParsed = URL.parse(leftPageUrl);
  const rightParsed = URL.parse(rightPageUrl);
  if (!leftParsed || !rightParsed) return false;
  if (
    (leftParsed.protocol !== "http:" && leftParsed.protocol !== "https:") ||
    (rightParsed.protocol !== "http:" && rightParsed.protocol !== "https:")
  )
    return false;
  if (leftParsed.origin !== rightParsed.origin) return false;
  const leftRaw = leftParsed.pathname.toLowerCase().split("/").filter(Boolean);
  const rightRaw = rightParsed.pathname
    .toLowerCase()
    .split("/")
    .filter(Boolean);
  if (leftRaw.length === 0 || rightRaw.length === 0) return true;
  const leftScope = normalizedPostingScopeSegments(leftParsed.pathname);
  const rightScope = normalizedPostingScopeSegments(rightParsed.pathname);
  const shorter =
    leftScope.length <= rightScope.length ? leftScope : rightScope;
  const longer = leftScope.length <= rightScope.length ? rightScope : leftScope;
  if (shorter.length === 1) {
    return (
      leftScope.length === rightScope.length && leftScope[0] === rightScope[0]
    );
  }
  return shorter.every((segment, index) => longer[index] === segment);
}
