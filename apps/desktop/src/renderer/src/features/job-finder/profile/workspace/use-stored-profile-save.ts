import { useEffect, useState, useRef } from "react";
import type {
  ProfileRecordCollection,
  CandidateProfile,
  JobSearchPreferences,
  ProfileEditBatch,
} from "@nestor/contracts";
import { profileEdits } from "../editing/drafts/profile-edits";
import type { Dispatch, SetStateAction } from "react";
import type { ProfileWorkflow } from "./use-profile-workflow";
import type {
  RecordPages,
  ProfileEditorRecords,
} from "../background/records/use-profile-record-pages";
import type {
  StoredProfile,
  SavedProfileRecords,
} from "./stored-profile-types";

type OwnProfileWrites = Map<string, { before: unknown; after: unknown }>;

type ProfileWriteState = ReturnType<typeof useProfileWriteState>;

export function useProfileWriteState() {
  const [saved, setSaved] = useState<SavedProfileRecords>({
    upsert: [],
    remove: [],
  });
  const ownWrites = useRef<OwnProfileWrites>(new Map());
  return { saved, setSaved, ownWrites };
}

export function useClearProfileWriteExpectations(
  ownWrites: ProfileWriteState["ownWrites"],
  dirty: boolean,
  saving: boolean,
) {
  // Once edits have landed and the form is clean, drop earlier own-write
  // expectations so a later conflicting edit is never silently masked.
  useEffect(() => {
    if (!dirty && !saving) ownWrites.current.clear();
  }, [dirty, saving]);
}

export function useStoredProfileSaveActions(
  store: StoredProfile,
  records: ProfileEditorRecords,
  { ownWrites, setSaved }: ProfileWriteState,
  {
    pagesByCollection,
    setMessage,
  }: {
    pagesByCollection: RecordPages;
    setMessage: ProfileWorkflow["setMessage"];
  },
) {
  const keptDraft = useRef<{ key: string; id: string } | null>(null);
  function prepareEdits(
    nextProfile: CandidateProfile,
    nextGoals: JobSearchPreferences,
    baseline?: { profile: CandidateProfile; goals: JobSearchPreferences },
  ) {
    const patch = profileEdits({
      overview: store.overview!,
      records,
      goals: store.goals!,
      nextProfile,
      nextGoals,
      ...(baseline
        ? { beforeProfile: baseline.profile, beforeGoals: baseline.goals }
        : {}),
    });
    rebaseOwnProfileWrites(patch, ownWrites.current);
    return patch;
  }
  function draftFor(patch: ProfileEditBatch) {
    const key = JSON.stringify(patch);
    if (keptDraft.current?.key !== key)
      keptDraft.current = { key, id: crypto.randomUUID() };
    return { id: keptDraft.current.id, edits: patch };
  }

  return {
    onPreserveEdits: async (
      nextProfile: CandidateProfile,
      nextGoals: JobSearchPreferences,
      baseline: { profile: CandidateProfile; goals: JobSearchPreferences },
    ) => {
      await window.nestor.jobs.run(
        "put_profile_draft",
        draftFor(prepareEdits(nextProfile, nextGoals, baseline)),
      );
    },
    onDiscardEdits: async () => {
      if (keptDraft.current)
        await window.nestor.jobs.run("clear_profile_draft", {
          id: keptDraft.current.id,
        });
    },
    onSaveAll: async (
      nextProfile: CandidateProfile,
      nextGoals: JobSearchPreferences,
      _section?: "sources",
      baseline?: { profile: CandidateProfile; goals: JobSearchPreferences },
    ) => {
      const patch = prepareEdits(nextProfile, nextGoals, baseline);
      const draft = draftFor(patch);
      await window.nestor.jobs.run("put_profile_draft", draft);
      const ok = await store.save({ ...patch, draftId: draft.id });
      if (ok) {
        rememberOwnProfileWrites(patch, ownWrites.current);
        await reconcileSavedProfileRecords(patch, pagesByCollection, setSaved);
        setMessage("Profile saved.");
      }
      return ok;
    },
  };
}

function rebaseOwnProfileWrites(
  patch: ProfileEditBatch,
  ownWrites: OwnProfileWrites,
) {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  for (const [scope, values] of [
    ["profile", patch.profile],
    ["goals", patch.goals],
  ] as const) {
    for (const [kind, expected] of [
      ["fields", values?.expected],
      ["lists", values?.expectedLists],
    ] as const) {
      if (!expected) continue;
      for (const key of Object.keys(expected)) {
        const previous = ownWrites.get(`${scope}.${kind}.${key}`);
        if (
          previous &&
          same((expected as Record<string, unknown>)[key], previous.before)
        )
          Object.assign(expected, { [key]: previous.after });
      }
    }
  }
  for (const row of patch.expectedRecords) {
    const previous = ownWrites.get(`record.${row.collection}.${row.id}`);
    if (previous && same(row.value, previous.before))
      row.value = previous.after as typeof row.value;
  }
  if (patch.expectedWorkPermissions !== undefined) {
    const previous = ownWrites.get("profile.workPermissions");
    if (previous && same(patch.expectedWorkPermissions, previous.before))
      patch.expectedWorkPermissions =
        previous.after as typeof patch.expectedWorkPermissions;
  }
}

function rememberOwnProfileWrites(
  patch: ProfileEditBatch,
  ownWrites: OwnProfileWrites,
) {
  for (const [scope, values] of [
    ["profile", patch.profile],
    ["goals", patch.goals],
  ] as const)
    for (const [kind, changes, expected] of [
      ["fields", values?.fields, values?.expected],
      ["lists", values?.lists, values?.expectedLists],
    ] as const)
      for (const [key, value] of Object.entries(changes ?? {}))
        ownWrites.set(`${scope}.${kind}.${key}`, {
          before: expected?.[key as keyof typeof expected],
          after: value,
        });
  for (const row of patch.expectedRecords)
    ownWrites.set(`record.${row.collection}.${row.id}`, {
      before: row.value,
      after:
        patch.upsert.find(
          (value) =>
            value.collection === row.collection && value.record.id === row.id,
        ) ?? null,
    });
  if (patch.workPermissions !== undefined)
    ownWrites.set("profile.workPermissions", {
      before: patch.expectedWorkPermissions,
      after: patch.workPermissions,
    });
}

async function reconcileSavedProfileRecords(
  patch: ProfileEditBatch,
  pageByCollection: RecordPages,
  setSaved: Dispatch<SetStateAction<SavedProfileRecords>>,
) {
  const touchedCollections = new Set<ProfileRecordCollection>([
    ...patch.upsert.map((row) => row.collection),
    ...patch.remove.map((row) => row.collection),
  ]);
  const refreshedByCollection = new Map<ProfileRecordCollection, Set<string>>();
  await Promise.all(
    [...touchedCollections].map(async (collection) => {
      const refreshed = await pageByCollection[collection].refresh();
      if (refreshed) {
        refreshedByCollection.set(
          collection,
          new Set(refreshed.rows.map((row) => row.record.id)),
        );
      }
    }),
  );
  setSaved((previous) => {
    const key = (row: {
      collection: ProfileRecordCollection;
      id?: string;
      record?: { id: string };
    }) => `${row.collection}:${row.id ?? row.record!.id}`;
    const changed = new Set([...patch.upsert, ...patch.remove].map(key));
    const remainingUpserts = patch.upsert.filter((row) => {
      const refreshedIds = refreshedByCollection.get(row.collection);
      return !refreshedIds || !refreshedIds.has(row.record.id);
    });
    const remainingRemoves = patch.remove.filter(
      (row) => !refreshedByCollection.has(row.collection),
    );
    return {
      upsert: [
        ...previous.upsert.filter((row) => {
          if (changed.has(key(row))) return false;
          const refreshedIds = refreshedByCollection.get(row.collection);
          return !refreshedIds || !refreshedIds.has(row.record.id);
        }),
        ...remainingUpserts,
      ],
      remove: [
        ...previous.remove.filter(
          (row) =>
            !changed.has(key(row)) &&
            !refreshedByCollection.has(row.collection),
        ),
        ...remainingRemoves,
      ],
    };
  });
}
