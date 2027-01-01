import { normalizeFactText } from "../profile-edit-assistance/profile-edit-review";
import {
  type DescriptorAliasSpan,
  type CommandClause,
  clauseSeparatorPattern,
  trailingCommandVerbPattern,
  collectCommandLikeSpans,
} from "./profile-command-spans";
import type { FieldDescriptor } from "./profile-field-values";

export function buildClausesFromSpans(
  rawRequest: string,
  spans: ReadonlyArray<DescriptorAliasSpan>,
  acceptedSpanSet: ReadonlySet<DescriptorAliasSpan>,
): CommandClause[] {
  const clauses: CommandClause[] = [];
  let clauseStart = 0;

  spans.forEach((span, index) => {
    const hasFollowingSpan = index + 1 < spans.length;
    const followingSpan = hasFollowingSpan ? spans[index + 1]! : null;
    const boundaryEnd = hasFollowingSpan
      ? spans[index + 1]!.start
      : rawRequest.length;
    const gap = rawRequest.slice(span.end, boundaryEnd);
    // Cut just before the LAST separator in the gap so a trailing connector
    // such as "and" joins the next clause while separators that belong to the
    // value itself (commas in lists) stay put. The final field owns its whole
    // remainder: with no follow-up command, separators are part of the value.
    let cutOffsetWithinGap = gap.length;

    if (hasFollowingSpan) {
      for (const match of gap.matchAll(clauseSeparatorPattern)) {
        cutOffsetWithinGap = match.index ?? cutOffsetWithinGap;
      }

      if (cutOffsetWithinGap === gap.length) {
        const trailingVerbMatch = gap.match(trailingCommandVerbPattern);

        if (trailingVerbMatch && trailingVerbMatch.index !== undefined) {
          cutOffsetWithinGap = trailingVerbMatch.index;
        }
      }

      // A possessive phrase can introduce a follow-on command without an
      // explicit connector. Keep the preceding value, but cut its trailing
      // "my" before the accepted specialist span begins.
      if (cutOffsetWithinGap === gap.length && followingSpan !== null) {
        const ownershipMatch = gap.match(/\bmy\s*$/i);
        if (
          ownershipMatch?.index !== undefined &&
          acceptedSpanSet.has(followingSpan)
        ) {
          cutOffsetWithinGap = ownershipMatch.index;
        }
      }
    }

    const text = rawRequest.slice(clauseStart, span.end + cutOffsetWithinGap);

    clauses.push({
      descriptorIndex: span.descriptorIndex,
      family: span.family,
      isAcceptedCommand: acceptedSpanSet.has(span),
      normalizedText: normalizeFactText(text),
      text,
    });
    clauseStart = span.end + cutOffsetWithinGap;
  });

  // When one field is mentioned twice the later mention wins, but it keeps the
  // earlier mention's position in the emitted group order. Foreign clauses
  // never collapse: "expected salary" and "minimum salary" both belong to one
  // record of the same family and stay separate clauses.
  const retainedIndexes = new Map<number, number>();

  clauses.forEach((clause, index) => {
    if (clause.descriptorIndex !== -1) {
      retainedIndexes.set(clause.descriptorIndex, index);
    }
  });

  return clauses.filter(
    (clause, index) =>
      clause.descriptorIndex === -1 ||
      retainedIndexes.get(clause.descriptorIndex) === index,
  );
}

/**
 * Full clause segmentation for one request. Descriptor spans keep their
 * descriptor index; specialist-owned families are tagged so salary and
 * location/target-role builders can extract exactly their own clause.
 */
export function segmentCommandClauses(
  rawRequest: string,
  descriptors: ReadonlyArray<FieldDescriptor<unknown>>,
): CommandClause[] {
  const { acceptedSpans, segmentationSpans } = collectCommandLikeSpans(
    rawRequest,
    descriptors,
  );

  return buildClausesFromSpans(
    rawRequest,
    segmentationSpans,
    new Set(acceptedSpans),
  );
}
