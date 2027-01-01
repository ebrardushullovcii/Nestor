import { normalizeText } from "../../shared/job-finder-text-and-ids";
import type {
  SourceDebugWorkerAttempt,
  SourceInstructionArtifact,
} from "@nestor/contracts";

const APPLY_PATH_NEGATION_PATTERN =
  /\b(?:not|no|never|neither|nor|without|instead of|rather than|doesn t|does not|don t|do not|didn t|did not|isn t|is not|aren t|are not|won t|will not|cannot|can t|non)\b/i;

const ON_SITE_APPLY_PATTERNS: readonly RegExp[] = [
  /\beasy apply\b/gi,
  /\bquick apply\b/gi,
  /\binline (?:apply|application)\b/gi,
  /\bon site (?:\d+ step |multi step )?(?:quick )?(?:apply|application|wizard|form|portal|flow)\b/gi,
  /\bapply on (?:the )?site\b/gi,
  /\bin (?:app|platform|site) (?:apply|application|wizard|form|portal)\b/gi,
  /\bbuilt in (?:apply|application|wizard|form|portal)\b/gi,
  /\bnative (?:apply|application|wizard|form|portal)\b/gi,
  /\bhosted (?:apply|application|wizard|form|portal)\b/gi,
  /\bsame (?:site|host|domain) (?:apply|application|wizard|form|portal)\b/gi,
  /\bstays? on site\b/gi,
  /\b(?:\d+ step|multi step) (?:quick )?(?:apply|application)(?: wizard| form| flow)?\b/gi,
  /\b(?:quick apply|application) wizard\b/gi,
];

const EXTERNAL_APPLY_PATTERNS_GENERAL: readonly RegExp[] = [
  /\bexternal redirect\b/gi,
  /\bemployer redirect\b/gi,
  /\bredirect(?:s|ed|ing)? to (?:an? |the )?(?:company|employer|external|third party|ats)\b/gi,
  /\bcompany site\b/gi,
  /\bemployer s? site\b/gi,
  /\bexternal apply\b/gi,
  /\bexternal site\b/gi,
  /\bexternal ats\b/gi,
  /\bexternal url\b/gi,
  /\boff site\b/gi,
  /\bapply\b[^.;!?\n]{0,40}\bredirect(?:s|ed|ing)?\b/gi,
  /\bredirect(?:s|ed|ing)?\b[^.;!?\n]{0,40}\bapply\b/gi,
];

const EXTERNAL_APPLY_PATTERNS_APPLY_NOTES: readonly RegExp[] = [
  ...EXTERNAL_APPLY_PATTERNS_GENERAL,
  /\bredirect(?:s|ed|ing)?\b/gi,
];

const AUTH_REDIRECT_CLAUSE_PATTERN =
  /\bredirect(?:s|ed|ing)?\s+to\b[^.;!?\n]{0,45}\b(?:sign up|signup|sign in|signin|log in|login|register|registration|auth|account)\b/i;

const AUTH_REQUIREMENT_PATTERNS: readonly RegExp[] = [
  /\b(?:job seeker |candidate |user |site |platform )?account(?:\s+or\s+[^.;!?\n]{1,40})?\s+(?:is\s+)?(?:required|needed|necessary|mandatory)\b/gi,
  /\b(?:requires?|needs?|demands?|must have|gated (?:by|behind)|blocked by|behind)\b[^.;!?\n]{0,40}\b(?:account|sign in|signin|sign up|signup|log in|login|registration|authentication|sso)\b/gi,
  /\b(?:sign in|signin|sign up|signup|log in|login|creating an account|create an account|register(?:ing)?|registration|authentication)\s+(?:is\s+)?(?:required|needed|mandatory|necessary)\b/gi,
  /\b(?:must|have to|need to)\s+(?:sign in|signin|sign up|signup|log in|login|create an account|register|authenticate)\b/gi,
  /\b(?:login|log in|sign in|sign up|auth(?:entication)?|account)\s+(?:wall|gate|required)\b/gi,
  /\b(?:redirects?|sends?\s+(?:you|the user|applicants?)|routes?|leads?|prompts?\s+for)\b[^.;!?\n]{0,45}\b(?:sign up|signup|sign in|signin|log in|login|register|registration)\b/gi,
];

const AUTH_PATH_IN_TEXT_PATTERN =
  /(?:^|[\s(`"'[])\/(?:sign-up|signup|sign-in|signin|log-in|login|register|registration|auth|oauth|account)(?:\/[A-Za-z0-9._~-]+)*/iu;

function hasAffirmativeApplyMatch(
  lines: readonly string[],
  patterns: readonly RegExp[],
  options: { ignoreAuthOnlyRedirects?: boolean } = {},
): boolean {
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }

    const clauses = line.split(/[,.;!?\n]+/);
    for (const rawClause of clauses) {
      const clause = normalizeText(rawClause);
      if (!clause) {
        continue;
      }

      if (
        options.ignoreAuthOnlyRedirects &&
        AUTH_REDIRECT_CLAUSE_PATTERN.test(clause) &&
        !/\b(?:company|employer|external|third party|ats|off site)\b/i.test(
          clause,
        )
      ) {
        continue;
      }

      for (const pattern of patterns) {
        if (clauseHasAffirmativeMatch(clause, pattern)) return true;
      }
    }
  }

  return false;
}

export function lineReportsAuthRequirement(
  line: string,
  includeApplyAuthPaths: boolean,
): boolean {
  if (hasAffirmativeApplyMatch([line], AUTH_REQUIREMENT_PATTERNS)) {
    return true;
  }
  if (includeApplyAuthPaths && AUTH_PATH_IN_TEXT_PATTERN.test(line)) {
    const normalized = normalizeText(line);
    if (!APPLY_PATH_NEGATION_PATTERN.test(normalized)) {
      return true;
    }
  }
  return false;
}

function classifyApplyPathLines(
  lines: readonly string[],
  allowBareRedirect: boolean,
): "easy_apply" | "external_redirect" | null {
  if (lines.length === 0) {
    return null;
  }

  if (hasAffirmativeApplyMatch(lines, ON_SITE_APPLY_PATTERNS)) {
    return "easy_apply";
  }

  if (
    hasAffirmativeApplyMatch(
      lines,
      allowBareRedirect
        ? EXTERNAL_APPLY_PATTERNS_APPLY_NOTES
        : EXTERNAL_APPLY_PATTERNS_GENERAL,
      { ignoreAuthOnlyRedirects: true },
    )
  ) {
    return "external_redirect";
  }

  return null;
}

export function inferApplyPath(
  attempts: readonly SourceDebugWorkerAttempt[],
  existing: SourceInstructionArtifact | null,
) {
  const succeededReplayAttempts = attempts.filter(
    (attempt) =>
      attempt.phase === "replay_verification" &&
      attempt.outcome === "succeeded",
  );
  const replayApplyNotes = [...succeededReplayAttempts]
    .reverse()
    .flatMap((attempt) =>
      attempt.confirmedFacts.filter((fact) => /^apply note:/i.test(fact)),
    );
  const structuredApplyLines = [...attempts]
    .reverse()
    .flatMap((attempt) => [
      ...attempt.confirmedFacts.filter((fact) => /^apply note:/i.test(fact)),
      ...(attempt.phase === "apply_path_validation"
        ? [attempt.resultSummary, ...attempt.confirmedFacts]
        : []),
    ]);

  // Preserve an explicitly confirmed on-site apply / Quick Apply wizard as
  // "easy_apply" even when authMarkers also report an account requirement;
  // downstream apply needs BOTH facts. Sign-up-only walls without an observed
  // on-site or external path still classify as null -> "unknown".
  const fromReplayApplyNotes = classifyApplyPathLines(replayApplyNotes, true);
  if (fromReplayApplyNotes) {
    return fromReplayApplyNotes;
  }

  const fromStructuredApply = classifyApplyPathLines(
    structuredApplyLines,
    true,
  );
  if (fromStructuredApply) {
    return fromStructuredApply;
  }

  const generalAttemptLines = [...attempts]
    .reverse()
    .flatMap((attempt) => [
      ...attempt.confirmedFacts.filter((fact) => !/^apply note:/i.test(fact)),
      attempt.resultSummary,
      ...attempt.visualEvidence.map((visual) => visual.summary),
    ]);
  const fromGeneralAttempts = classifyApplyPathLines(
    generalAttemptLines,
    false,
  );
  if (fromGeneralAttempts) {
    return fromGeneralAttempts;
  }

  const fromExistingGuidance = classifyApplyPathLines(
    existing?.applyGuidance ?? [],
    true,
  );
  if (fromExistingGuidance) {
    return fromExistingGuidance;
  }

  const priorApplyPath = existing?.intelligence.apply.applyPath;
  if (priorApplyPath && priorApplyPath !== "unknown") {
    return priorApplyPath;
  }

  return "unknown" as const;
}

function clauseHasAffirmativeMatch(clause: string, pattern: RegExp): boolean {
  pattern.lastIndex = 0;
  let match = pattern.exec(clause);
  while (match) {
    const prefix = clause.slice(0, match.index);
    const localPrefix =
      prefix.split(/\b(?:and|but|however|while|whereas)\b/i).at(-1) ?? prefix;
    if (
      !APPLY_PATH_NEGATION_PATTERN.test(localPrefix) &&
      !APPLY_PATH_NEGATION_PATTERN.test(match[0])
    ) {
      return true;
    }
    match = pattern.exec(clause);
  }
  return false;
}
