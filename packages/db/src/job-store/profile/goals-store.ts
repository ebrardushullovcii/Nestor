import {
  GoalFieldsSchema,
  GoalListsSchema,
  GoalValuesSchema,
  JobSearchPreferencesSchema,
  PatchGoalsInputSchema,
  type GoalValues,
  type JobSearchPreferences,
  type PatchGoalsInput,
} from "@nestor/contracts";

import type { JobStore } from "../shared/store";
import { notifyProfile } from "./notices";
import {
  createProfileItems,
  createScalarValues,
  flatten,
  flattenCleared,
  flattenLists,
  inflate,
  patchLists,
  readLists,
  scalarSchema,
  type ScalarTable,
} from "./profile-values";

const goalFields = Object.keys(GoalFieldsSchema.shape);
const goalLists = Object.keys(GoalListsSchema.shape);
const legacyPayFields = [
  "minimumSalaryUsd",
  "targetSalaryUsd",
  "salaryCurrency",
];
const payFields = goalFields.filter(
  (key) => key.startsWith("compensation.") || legacyPayFields.includes(key),
);
const GOALS_TABLE: ScalarTable = {
  name: "profile_goals",
  fields: goalFields,
  booleans: [],
  numbers: [
    "minimumSalaryUsd",
    "targetSalaryUsd",
    "compensation.minimum",
    "compensation.maximum",
    "weeklyHours.minimum",
    "weeklyHours.maximum",
  ],
  optional: goalFields.filter((key) => {
    const s =
      GoalFieldsSchema.shape[key as keyof typeof GoalFieldsSchema.shape];
    return s.isOptional() && !s.isNullable();
  }),
};
export const GOALS_SCHEMA = scalarSchema(GOALS_TABLE);
const defaultGoals = () =>
  JobSearchPreferencesSchema.parse({
    workModes: [],
    minimumSalaryUsd: null,
    approvalMode: "review_before_submit",
    tailoringMode: "balanced",
  });

/** What the person is looking for: roles, places, pay and hours. */
export function createGoalsStore(store: JobStore) {
  const items = createProfileItems(store);
  const goals = createScalarValues(
    store,
    GOALS_TABLE,
    flatten(defaultGoals(), goalFields),
  );
  const lists = () =>
    GoalListsSchema.parse(readLists(items, "goals", goalLists));
  const values = (): GoalValues =>
    GoalValuesSchema.parse({ fields: goals.read(), lists: lists() });
  const read = (): JobSearchPreferences =>
    JobSearchPreferencesSchema.parse(inflate({ ...goals.read(), ...lists() }));
  return {
    created: goals.created,
    values,
    read,
    replace(input: JobSearchPreferences): void {
      const next = JobSearchPreferencesSchema.parse(input);
      store.transaction(() => {
        let changed = goals.patch(flattenCleared(next, goalFields));
        changed =
          patchLists(items, "goals", flattenLists(next, goalLists)) || changed;
        read();
        if (changed) notifyProfile(store);
      });
    },
    patch(input: PatchGoalsInput): GoalValues {
      const patch = PatchGoalsInputSchema.parse(input);
      return store.transaction(() => {
        // Older files and partial pay writes can have different values
        // in the legacy columns than the projection the editor read.
        // Compare against that same projection inside this transaction.
        const editsPay = payFields.some((key) =>
          Object.hasOwn(patch.fields, key),
        );
        if (editsPay) goals.patch(flatten(read(), payFields));
        const changes = { ...patch.fields };
        if (
          changes["compensation.minimum"] === null ||
          changes["compensation.maximum"] === null ||
          changes["compensation.currency"] === null
        ) {
          // Without a structured amount or currency the compatibility
          // reader falls back to legacy pay. Don't revive a cleared range.
          changes.minimumSalaryUsd ??= null;
          changes.targetSalaryUsd ??= null;
          changes.salaryCurrency ??= null;
        }
        let changed = goals.patch(changes, patch.expected);
        changed =
          patchLists(items, "goals", patch.lists, patch.expectedLists) ||
          changed;
        const saved = read();
        if (editsPay) goals.patch(flatten(saved, legacyPayFields));
        if (changed) notifyProfile(store);
        return values();
      });
    },
  };
}
