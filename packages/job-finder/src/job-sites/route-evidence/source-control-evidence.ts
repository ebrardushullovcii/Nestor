import type { SourceDebugWorkerAttempt } from "@nestor/contracts";
import { stripGuidanceLabelPrefix } from "../instructions/source-guidance-topics";
import type { ReusableRouteKind } from "./source-route-reuse";
import { tryParseUrl } from "./source-observed-urls";

const MAX_CONCISE_CONTROL_NAME_CHARS = 80;

const CONTROL_ROLE_PREFIX_PATTERN =
  /^(button|input|combobox|checkbox|radio|select|dropdown|toggle|switch|tab|link|textbox|searchbox|listbox|menu|menuitem)\s*:\s*(.+)$/iu;

const CONTROL_ROLE_SUFFIX_PATTERN =
  /^(.+?)\s+(button|input|combobox|checkbox|radio|select|dropdown|toggle|switch|tab|link|textbox|searchbox|listbox|filter|field|control)$/iu;

const CONTROL_ACTION_VERB_SPLIT_PATTERN =
  /\s+(?:filters?|updates?|opens?|triggers?|fetches?|loads?|submits?|allows?|works?|requires?|applies?|clears?|resets?|sorts?|navigates?|redirects?|displays?|shows?|renders?|uses?|is|are|can|will|should)\b/iu;

function trimConciseControlLabel(raw: string): string | null {
  const cleaned = raw
    .replace(/\([^)]*[#.[][^)]*\)/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/^[\s"'`•-]+|[\s"'`.,;:!?-]+$/gu, "")
    .trim();
  if (
    cleaned.length < 2 ||
    cleaned.length > MAX_CONCISE_CONTROL_NAME_CHARS ||
    /^https?:\/\//iu.test(cleaned) ||
    cleaned.startsWith("/") ||
    /[.!?]\s+\S/u.test(cleaned)
  ) {
    return null;
  }
  return cleaned;
}

export function extractConciseControlNames(
  attempts: readonly SourceDebugWorkerAttempt[],
): string[] {
  const rawEntries = attempts.flatMap((attempt) => [
    ...(attempt.phaseEvidence?.visibleControls ?? []),
    ...attempt.confirmedFacts
      .filter((fact) => /^reliable control:/i.test(fact))
      .map(stripGuidanceLabelPrefix),
  ]);

  const names: string[] = [];
  const seen = new Set<string>();
  const pushName = (candidate: string | null) => {
    if (!candidate) {
      return;
    }
    const key = candidate.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    names.push(candidate);
  };

  for (const entry of rawEntries) {
    const normalized = entry.replace(/\s+/gu, " ").trim();
    if (!normalized) {
      continue;
    }

    const typedMatch = CONTROL_ROLE_PREFIX_PATTERN.exec(normalized);
    if (typedMatch) {
      pushName(trimConciseControlLabel(typedMatch[2] ?? ""));
      continue;
    }

    const quotedLabels = [...normalized.matchAll(/["']([^"']{2,60})["']/gu)]
      .map((match) => match[1]?.trim() ?? "")
      .filter(
        (label) =>
          Boolean(label) &&
          !/^(?:https?:\/\/|\/|[.#[])/iu.test(label) &&
          !/[={};]/u.test(label),
      );
    const hasSentenceProse =
      normalized.length > MAX_CONCISE_CONTROL_NAME_CHARS ||
      /[.!?]\s+\S/u.test(normalized) ||
      /[;—]| - /u.test(normalized) ||
      CONTROL_ACTION_VERB_SPLIT_PATTERN.test(normalized);

    if (!hasSentenceProse) {
      pushName(trimConciseControlLabel(normalized));
      continue;
    }

    let extractedAny = false;
    for (const label of quotedLabels) {
      const concise = trimConciseControlLabel(label);
      if (concise) {
        pushName(concise);
        extractedAny = true;
      }
    }

    collectActionSubjectLabels(normalized, extractedAny, pushName);
  }

  return names;
}

export function extractSelectorFingerprints(input: {
  attempts: readonly SourceDebugWorkerAttempt[];
  stableControlNames: readonly string[];
  detailRoutePatterns: readonly { pattern: string }[];
  startingRoutes: readonly { url: string; kind: ReusableRouteKind }[];
  targetStartingUrl: string;
}): string[] {
  const fingerprints: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined) => {
    const cleaned = raw?.replace(/\s+/gu, " ").trim() ?? "";
    if (!cleaned || cleaned.length > 100) {
      return;
    }
    const key = cleaned.toLowerCase();
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    fingerprints.push(cleaned);
  };

  const inspectLines = input.attempts.flatMap((attempt) => [
    ...(attempt.phaseEvidence?.visibleControls ?? []),
    ...attempt.confirmedFacts,
  ]);

  collectObservedSelectorFingerprints(inspectLines, push);

  // 7. Concise typed control-role fingerprints derived from stableControlNames.
  for (const control of input.stableControlNames) {
    const roleMatch = CONTROL_ROLE_SUFFIX_PATTERN.exec(control);
    if (roleMatch) {
      const label = roleMatch[1]!.trim();
      const role = roleMatch[2]!.toLowerCase();
      if (label.length >= 2) {
        push(`${role}:${label}`);
      }
    }
  }

  // 8. Observed detail and non-root starting/search route fingerprints.
  for (const detailPattern of input.detailRoutePatterns) {
    push(`route:${detailPattern.pattern}`);
  }
  const startingParsed = tryParseUrl(input.targetStartingUrl);
  for (const route of input.startingRoutes) {
    if (route.url === input.targetStartingUrl && route.kind === "anchor") {
      continue;
    }
    const parsed = tryParseUrl(route.url);
    if (!parsed) {
      continue;
    }
    if (
      startingParsed &&
      parsed.pathname === startingParsed.pathname &&
      !parsed.search
    ) {
      continue;
    }
    if (parsed.pathname !== "/" || parsed.search) {
      push(`route:${parsed.pathname}${parsed.search}`);
    }
  }

  return fingerprints;
}

function collectActionSubjectLabels(
  normalized: string,
  extractedAny: boolean,
  pushName: (value: string | null) => void,
) {
  const leadClause = normalized.split(/[;.\n—]| - /u)[0]?.trim() ?? "";
  const subjectPart = leadClause
    .split(CONTROL_ACTION_VERB_SPLIT_PATTERN)[0]
    ?.replace(
      /^(?:use|click|select|toggle|open|type in|enter)\s+(?:the\s+)?/iu,
      "",
    )
    .trim();
  if (subjectPart && subjectPart.length <= MAX_CONCISE_CONTROL_NAME_CHARS) {
    const parts = subjectPart
      .split(/\s+and\s+/iu)
      .map((part) => part.trim())
      .filter(Boolean);
    if (
      parts.length > 1 &&
      parts.every((part) => CONTROL_ROLE_SUFFIX_PATTERN.test(part))
    ) {
      for (const part of parts) {
        const concise = trimConciseControlLabel(part);
        if (concise) {
          pushName(concise);
          extractedAny = true;
        }
      }
    } else if (!extractedAny || CONTROL_ROLE_SUFFIX_PATTERN.test(subjectPart)) {
      const concise = trimConciseControlLabel(subjectPart);
      if (concise) {
        pushName(concise);
      }
    }
  }
}
function collectObservedSelectorFingerprints(
  inspectLines: readonly string[],
  push: (value: string | null | undefined) => void,
) {
  for (const rawLine of inspectLines) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }

    // 1. Explicit typed control fingerprints such as `button:Show all`.
    const typedMatch = CONTROL_ROLE_PREFIX_PATTERN.exec(line);
    if (typedMatch) {
      const role = typedMatch[1]!.toLowerCase();
      const label = trimConciseControlLabel(typedMatch[2] ?? "");
      if (label) {
        push(`${role}:${label}`);
      }
    }

    // 2. Concrete CSS / DOM / ARIA attribute selectors (e.g. `[data-testid="job-card"]`, `button[aria-label="Apply"]`).
    for (const match of line.matchAll(
      /(?:[a-z][a-z0-9-]*)?\[(?:data-[a-z0-9-]+|aria-[a-z0-9-]+|role|name|type|id|placeholder)(?:[~|^$*]?=(?:"[^"\n]{1,60}"|'[^'\n]{1,60}'|[^\s\]"'`]{1,60}))?\]/giu,
    )) {
      push(match[0]);
    }

    // 3. Explicit ARIA/test-id attribute assignments like `role="combobox"` or `aria-label="Location"`.
    for (const match of line.matchAll(
      /\b(?:role|aria-label|data-testid|data-test|data-cy)=(?:"[^"\n]{1,60}"|'[^'\n]{1,60}')/giu,
    )) {
      push(match[0]);
    }

    // 4. ID selectors in explicit selector contexts (parens, backticks, or tag#id).
    for (const match of line.matchAll(
      /(?:^|[\s(`])((?:[a-z][a-z0-9-]*)?#[a-z][a-z0-9_-]{1,50})(?=$|[\s)`.,;:])/giu,
    )) {
      push(match[1]);
    }

    // 5. Backtick-quoted class or compound selectors like `.job-card` or `input.search-field`.
    for (const match of line.matchAll(
      /`((?:[a-z][a-z0-9-]*)?\.[a-z][a-z0-9_-]{1,50}(?:\.[a-z][a-z0-9_-]{1,50})*)`/giu,
    )) {
      push(match[1]);
    }

    // 6. Explicit API / JSON endpoint paths mentioned in search/filter facts.
    for (const match of line.matchAll(
      /(?:^|[\s(`"'[])(\/[a-z0-9._~/-]*\.(?:json|xml|rss)(?:\?[a-z0-9._~=&%-]+)?)/giu,
    )) {
      push(`route:${match[1]}`);
    }
  }
}
