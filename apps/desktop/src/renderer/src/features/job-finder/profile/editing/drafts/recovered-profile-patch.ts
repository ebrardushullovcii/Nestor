import { ProfileRecordSchema } from "@nestor/contracts";
import type { ProfileEditsDraft } from "@nestor/contracts";

function leaf(input: unknown, key: string): unknown {
  for (const part of key.split("."))
    input =
      input && typeof input === "object"
        ? (input as Record<string, unknown>)[part]
        : undefined;
  return input;
}

export function getDraftRecordEdits(edits: ProfileEditsDraft["edits"]) {
  const recordEdits = edits.upsert.map((row) => {
    const before = edits.expectedRecords.find(
      (expected) =>
        expected.collection === row.collection && expected.id === row.record.id,
    )?.value;
    const fields = Object.fromEntries(
      Object.entries(row.record).filter(
        ([key, item]) =>
          key !== "id" &&
          (!before ||
            JSON.stringify(leaf(before.record, key)) !== JSON.stringify(item)),
      ),
    );
    return { row, fields };
  });

  return recordEdits;
}

export type DraftRecordEdits = ReturnType<typeof getDraftRecordEdits>;

export async function buildRecoveredProfilePatch(
  draft: ProfileEditsDraft,
  recordEdits: DraftRecordEdits,
) {
  const { edits } = draft;
  const [profile, goals] = await Promise.all([
    window.nestor.jobs.run("get_profile", {}),
    window.nestor.jobs.run("get_profile_goals", {}),
  ]);
  const expectedRecords = await Promise.all(
    edits.expectedRecords.map(async (row) => ({
      ...row,
      value: await window.nestor.jobs.run("get_profile_record", {
        collection: row.collection,
        id: row.id,
      }),
    })),
  );
  return {
    ...edits,
    draftId: draft.id,
    requireCurrentDraft: true,
    expectedRecords,
    upsert: recordEdits.map(({ row, fields }) => {
      const current = expectedRecords.find(
        (expected) =>
          expected.collection === row.collection &&
          expected.id === row.record.id,
      )?.value;
      return current
        ? ProfileRecordSchema.parse({
            collection: row.collection,
            record: { ...current.record, ...fields },
          })
        : row;
    }),
    profile: edits.profile
      ? {
          ...edits.profile,
          expected: Object.fromEntries(
            Object.keys(edits.profile.fields).map((key) => [
              key,
              profile.fields[key as keyof typeof profile.fields],
            ]),
          ),
          expectedLists: Object.fromEntries(
            Object.keys(edits.profile.lists).map((key) => [
              key,
              profile.lists[key as keyof typeof profile.lists] ?? [],
            ]),
          ),
        }
      : undefined,
    goals: edits.goals
      ? {
          ...edits.goals,
          expected: Object.fromEntries(
            Object.keys(edits.goals.fields).map((key) => [
              key,
              leaf(goals, key),
            ]),
          ),
          expectedLists: Object.fromEntries(
            Object.keys(edits.goals.lists).map((key) => [
              key,
              leaf(goals, key) ?? [],
            ]),
          ),
        }
      : undefined,
    expectedWorkPermissions: edits.workPermissions
      ? profile.limitedWorkPermissions
      : undefined,
  };
}
