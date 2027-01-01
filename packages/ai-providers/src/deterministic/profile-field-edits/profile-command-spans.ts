import type { FieldDescriptor } from "./profile-field-patch-groups";

/**
 * Command families owned by specialist builders (salary, displayed location,
 * target roles). Their mentions are never staged by the generic descriptor
 * pipeline, but they must still cut clauses so descriptor values never absorb
 * a later command's text.
 */
export type ForeignCommandFamily =
  | "salary"
  | "current_location"
  | "target_roles";

export interface DescriptorAliasSpan {
  readonly descriptorIndex: number;
  readonly end: number;
  readonly family: ForeignCommandFamily | null;
  readonly start: number;
}

export interface CommandClause {
  readonly descriptorIndex: number;
  readonly family: ForeignCommandFamily | null;
  readonly isAcceptedCommand: boolean;
  readonly normalizedText: string;
  readonly text: string;
}

export const clauseSeparatorPattern = /(?:\band\b|[,;])/gi;

// Non-global twin for prose detection; global lastIndex state must never leak
// between calls.
const clauseSeparatorTestPattern = /(?:\band\b|[,;])/i;

// Sentence-style follow-on commands ("...to x@y.com. Set my phone to 555") cut
// at the trailing command verb instead of at every period, which would corrupt
// values such as emails or "Node.js".
export const trailingCommandVerbPattern =
  /\s*(?:[,;]|\b(?:and|then|also)\b|\.)?\s*(?:please\s+)?(?:set|update|change|make|switch|use)\s+(?:my\s+|the\s+|our\s+)?$/i;

const spanAssignmentMarkerPattern = /^\s*(?:to|as|is|should\s+be|:|=)\b/i;

const spanDirectValuePattern = /^\s*(?:yes|no)\b/i;

const clearVerbPrefixPattern =
  /\b(?:clear|delete|remove|erase|reset|blank|empty)\s+(?:my\s+|the\s+|our\s+)?$/i;

export const clearVerbMaskPattern =
  /\b(?:clear|delete|remove|erase|reset|blank|empty)\b/g;

const foreignFamilyPatterns: ReadonlyArray<{
  readonly family: ForeignCommandFamily;
  readonly pattern: RegExp;
}> = [
  {
    family: "salary",
    pattern:
      /\b(?:salary|compensation|pay|wage|floor|min|minimum|max|maximum|target|range|expect(?:ed|ing|ations?)?)\b/gi,
  },
  {
    family: "current_location",
    pattern: /\b(?:displayed location|current location|location)\b/gi,
  },
  {
    family: "target_roles",
    pattern: /\b(?:target roles?|looking for)\b/gi,
  },
];

// "salary range is 120000", "expected salary to be 2k" and "minimum salary to
// 180000" all carry a modifier between the keyword and the assignment marker.
const salaryAssignmentTailPattern =
  /^\s*(?:salary|compensation|pay|wage|range|expectations?|expect(?:ed|ing)?|minimum|min|maximum|max|target|floor|top|cap)?\s*(?:is|are|should\s+be|to(?:\s+(?:only\s+)?be)?|of|at|:|=)\s*(?:US\$|[$€£])?\s*[\d,.]+/i;

const salaryBareAmountTailPattern = /^\s*(?:US\$|[$€£])?\s*[\d,.]+/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A mention only counts as a field command when the text right after the alias
 * looks like an assignment ("email to x", "phone: y") or the text right before
 * it is a clear verb ("delete my email"). Mentions that fail this check are
 * treated as prose inside another field's value instead of commands.
 */
function isCommandLikeSpan(
  rawRequest: string,
  span: DescriptorAliasSpan,
): boolean {
  const tailAfterAlias = rawRequest.slice(span.end, span.end + 18);
  const prefixBeforeAlias = rawRequest.slice(
    Math.max(0, span.start - 32),
    span.start,
  );

  return (
    spanAssignmentMarkerPattern.test(tailAfterAlias) ||
    spanDirectValuePattern.test(tailAfterAlias) ||
    clearVerbPrefixPattern.test(prefixBeforeAlias)
  );
}

/**
 * A salary keyword inside an unfinished value ("set my headline to Pay 300 per
 * month") is prose, not a command. It stops being prose once a clause
 * separator sets it apart ("my email to a@b.com and my salary to 180000").
 */
function salaryMentionIsValueProse(
  rawRequest: string,
  previousSpanEnd: number | null,
  spanStart: number,
): boolean {
  if (previousSpanEnd === null) {
    return false;
  }

  const gap = rawRequest.slice(previousSpanEnd, spanStart);

  if (clauseSeparatorTestPattern.test(gap)) {
    return false;
  }

  // A fresh possessive phrase is also an explicit command boundary even when
  // the user omits punctuation or a connector: "email to a@b.com my expected
  // salary is 180000". Ordinary value prose such as "headline to Pay 300 per
  // month" has no such ownership marker and remains part of the field value.
  if (/\bmy\s*$/i.test(gap)) {
    return false;
  }

  return spanAssignmentMarkerPattern.test(gap);
}

function isForeignSpanCommandLike(
  rawRequest: string,
  span: DescriptorAliasSpan,
  previousSpanEnd: number | null,
): boolean {
  const tailAfterSpan = rawRequest.slice(span.end, span.end + 42);
  const prefixBeforeSpan = rawRequest.slice(
    Math.max(0, span.start - 32),
    span.start,
  );

  if (clearVerbPrefixPattern.test(prefixBeforeSpan)) {
    return true;
  }

  if (span.family !== "salary") {
    return (
      spanAssignmentMarkerPattern.test(tailAfterSpan) ||
      spanDirectValuePattern.test(tailAfterSpan)
    );
  }

  if (
    !salaryAssignmentTailPattern.test(tailAfterSpan) &&
    !salaryBareAmountTailPattern.test(tailAfterSpan)
  ) {
    return false;
  }

  return !salaryMentionIsValueProse(rawRequest, previousSpanEnd, span.start);
}

function collectAllSpans(
  rawRequest: string,
  descriptors: ReadonlyArray<FieldDescriptor<unknown>>,
): DescriptorAliasSpan[] {
  const allSpans: DescriptorAliasSpan[] = [];

  descriptors.forEach((descriptor, descriptorIndex) => {
    for (const alias of descriptor.aliases) {
      const pattern = new RegExp(`\\b${escapeRegExp(alias)}\\b`, "gi");

      for (const match of rawRequest.matchAll(pattern)) {
        const start = match.index;

        if (start === undefined) {
          continue;
        }

        allSpans.push({
          descriptorIndex,
          end: start + match[0].length,
          family:
            descriptor.key === "currentLocation" ? "current_location" : null,
          start,
        });
      }
    }
  });

  for (const { family, pattern } of foreignFamilyPatterns) {
    for (const match of rawRequest.matchAll(pattern)) {
      const start = match.index;

      if (start === undefined) {
        continue;
      }

      allSpans.push({
        descriptorIndex: -1,
        end: start + match[0].length,
        family,
        start,
      });
    }
  }

  // Longest span wins an overlap so "secondary email" suppresses the nested
  // "email" mention and "salary expectations answer" suppresses the nested
  // "salary"/"expectations" keywords instead of firing competing clauses.
  const keptSpans: DescriptorAliasSpan[] = [];
  const orderedBySpecificity = [...allSpans].sort((left, right) => {
    const leftLength = left.end - left.start;
    const rightLength = right.end - right.start;

    return rightLength - leftLength || left.start - right.start;
  });

  for (const span of orderedBySpecificity) {
    if (
      keptSpans.some((kept) => span.start < kept.end && kept.start < span.end)
    ) {
      continue;
    }

    keptSpans.push(span);
  }

  const orderedByPosition = keptSpans.sort(
    (left, right) => left.start - right.start,
  );

  // Split keywords of one phrase ("my expected salary", "minimum salary",
  // "salary range") form a single command span; two distinct commands joined
  // by "and"/"," never merge because their gap carries a separator.
  const mergedByPhrase: DescriptorAliasSpan[] = [];

  for (const span of orderedByPosition) {
    const previous = mergedByPhrase.at(-1);

    if (
      previous &&
      span.family !== null &&
      previous.family === span.family &&
      span.descriptorIndex === -1 &&
      previous.descriptorIndex === -1 &&
      /^[\s-]*$/.test(rawRequest.slice(previous.end, span.start))
    ) {
      mergedByPhrase[mergedByPhrase.length - 1] = {
        descriptorIndex: -1,
        end: span.end,
        family: span.family,
        start: previous.start,
      };
      continue;
    }

    mergedByPhrase.push(span);
  }

  return mergedByPhrase;
}

export function collectCommandLikeSpans(
  rawRequest: string,
  descriptors: ReadonlyArray<FieldDescriptor<unknown>>,
): {
  acceptedSpans: DescriptorAliasSpan[];
  segmentationSpans: DescriptorAliasSpan[];
} {
  const orderedByPosition = collectAllSpans(rawRequest, descriptors);
  const acceptedSpans: DescriptorAliasSpan[] = [];
  let previousSpanEnd: number | null = null;

  for (const span of orderedByPosition) {
    const isCommandLike =
      span.descriptorIndex === -1
        ? isForeignSpanCommandLike(rawRequest, span, previousSpanEnd)
        : isCommandLikeSpan(rawRequest, span);

    if (isCommandLike) {
      acceptedSpans.push(span);
    }

    previousSpanEnd = span.end;
  }

  // A rejected mention may still act as a pure clause boundary when it dangles
  // at the very end of the request ("set my tools to grep and my email"): the
  // boundary excises it from the previous field's value without becoming a
  // command itself. Mentions followed by more prose stay inside that prose.
  const lastKeptSpan = orderedByPosition.at(-1);
  const boundaryOnlySpans = orderedByPosition.filter(
    (span) =>
      !acceptedSpans.includes(span) &&
      span === lastKeptSpan &&
      rawRequest.slice(span.end).trim() === "",
  );

  return {
    acceptedSpans,
    segmentationSpans: [...acceptedSpans, ...boundaryOnlySpans].sort(
      (left, right) => left.start - right.start,
    ),
  };
}
