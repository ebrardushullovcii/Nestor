import {
  normalizeBenchmarkRecordIdentityParts,
  normalizeBenchmarkRecordString,
  normalizeComparableRecordValue,
  recordFieldMatches,
} from "./resume-benchmark-normalization";
import { safeDivide } from "./resume-benchmark-metric-math";

function normalizeRecordIdentity(
  value: Record<string, unknown> | null,
  keys: readonly string[],
): string | null {
  if (!value) {
    return null;
  }

  const parts = normalizeBenchmarkRecordIdentityParts(value, keys);

  if (parts.length === 0) {
    return null;
  }

  return parts.join("|");
}

function recordValueMatchesExpected(input: {
  actual: Record<string, unknown>;
  expected: Record<string, unknown>;
  keys: readonly string[];
}): boolean {
  return input.keys.every((key) => {
    const expectedValue = normalizeBenchmarkRecordString(input.expected[key]);
    const actualValue = normalizeBenchmarkRecordString(input.actual[key]);

    if (!expectedValue) {
      return true;
    }

    if (!actualValue) {
      return false;
    }

    return (
      actualValue === expectedValue ||
      actualValue.includes(expectedValue) ||
      expectedValue.includes(actualValue)
    );
  });
}

function normalizeRecordCollection(
  values: readonly Record<string, unknown>[],
  keys: readonly string[],
): Set<string> {
  const normalized = new Set<string>();

  for (const value of values) {
    const identity = normalizeRecordIdentity(value, keys);

    if (identity) {
      normalized.add(identity);
    }
  }

  return normalized;
}

export function scoreRecordF1(input: {
  expected: readonly Record<string, unknown>[];
  actual: readonly Record<string, unknown>[];
  keys: readonly string[];
}): number {
  if (input.expected.length === 0 && input.actual.length === 0) {
    return 1;
  }

  const expectedSet = normalizeRecordCollection(input.expected, input.keys);
  const actualSet = normalizeRecordCollection(input.actual, input.keys);

  if (expectedSet.size === 0 && actualSet.size === 0) {
    return 1;
  }

  const unmatchedExpected = new Set(expectedSet);
  const matchedActualIndexes = new Set<number>();
  let truePositives = 0;
  for (const [actualIndex, actualValue] of input.actual.entries()) {
    const actualIdentity = normalizeRecordIdentity(actualValue, input.keys);
    if (actualIdentity && unmatchedExpected.has(actualIdentity)) {
      truePositives += 1;
      unmatchedExpected.delete(actualIdentity);
      matchedActualIndexes.add(actualIndex);
      continue;
    }

    const actualParts = normalizeBenchmarkRecordIdentityParts(
      actualValue,
      input.keys,
    );
    if (actualParts.length === 0) {
      continue;
    }

    const containedExpected = [...unmatchedExpected].find(
      (expectedIdentity) => {
        const expectedParts = expectedIdentity.split("|");
        return expectedParts.every((expectedPart) =>
          actualParts.some(
            (actualPart) =>
              actualPart === expectedPart ||
              actualPart.includes(expectedPart) ||
              expectedPart.includes(actualPart),
          ),
        );
      },
    );

    if (containedExpected) {
      truePositives += 1;
      unmatchedExpected.delete(containedExpected);
      matchedActualIndexes.add(actualIndex);
    }
  }

  for (const expectedValue of input.expected) {
    const expectedIdentity = normalizeRecordIdentity(expectedValue, input.keys);
    if (!expectedIdentity || !unmatchedExpected.has(expectedIdentity)) {
      continue;
    }

    const matchingActualIndex = input.actual.findIndex(
      (actualValue, actualIndex) =>
        !matchedActualIndexes.has(actualIndex) &&
        recordValueMatchesExpected({
          actual: actualValue,
          expected: expectedValue,
          keys: input.keys,
        }),
    );

    if (matchingActualIndex !== -1) {
      truePositives += 1;
      unmatchedExpected.delete(expectedIdentity);
      matchedActualIndexes.add(matchingActualIndex);
    }
  }

  const precision = safeDivide(truePositives, actualSet.size);
  const recall = safeDivide(truePositives, expectedSet.size);

  if (precision === 0 && recall === 0) {
    return 0;
  }

  return (2 * precision * recall) / (precision + recall);
}

export function scoreOptionalRecordF1(input: {
  expected: readonly Record<string, unknown>[] | undefined;
  actual: readonly Record<string, unknown>[];
  keys: readonly string[];
}): number {
  return input.expected === undefined
    ? 1
    : scoreRecordF1({ ...input, expected: input.expected });
}

export function scoreRecordDetailAccuracy(input: {
  expected: readonly Record<string, unknown>[];
  actual: readonly Record<string, unknown>[];
  identityKeys: readonly string[];
  detailKeys: readonly string[];
}): number {
  let comparedFields = 0;
  let matchedFields = 0;

  for (const expectedRecord of input.expected) {
    const actualRecord = input.actual.find((candidate) =>
      recordValueMatchesExpected({
        actual: candidate,
        expected: expectedRecord,
        keys: input.identityKeys,
      }),
    );

    for (const key of input.detailKeys) {
      if (
        normalizeComparableRecordValue(expectedRecord[key], key).length === 0
      ) {
        continue;
      }
      comparedFields += 1;
      if (
        actualRecord &&
        recordFieldMatches(expectedRecord[key], actualRecord[key], key)
      ) {
        matchedFields += 1;
      }
    }
  }

  return comparedFields === 0 ? 1 : safeDivide(matchedFields, comparedFields);
}

export function summarizeRecordIdentities(input: {
  records: readonly Record<string, unknown>[];
  keys: readonly string[];
}): string[] {
  return input.records
    .map((record) => normalizeRecordIdentity(record, input.keys))
    .filter((entry): entry is string => Boolean(entry));
}
