import { describe, expect, test } from "vitest";

import {
  ProfileCoreListPatchFieldsSchema,
  ProfileCopilotPatchGroupSchema,
  ProfileIdentityPatchFieldsSchema,
} from "./index";

describe("contracts profile copilot schemas", () => {
  test("keeps omitted experience fields omitted and explicit false values", () => {
    const base = {
      id: "profile_patch_group_experience_partial",
      summary: "Update one role",
      applyMode: "needs_review" as const,
      createdAt: "2026-04-12T10:05:00.000Z",
    };
    const locationPatch = ProfileCopilotPatchGroupSchema.parse({
      ...base,
      operations: [
        {
          operation: "upsert_experience_record",
          record: { id: "experience_1", location: "Hamburg, Germany" },
        },
      ],
    });
    const endingPatch = ProfileCopilotPatchGroupSchema.parse({
      ...base,
      id: "profile_patch_group_experience_ending",
      operations: [
        {
          operation: "upsert_experience_record",
          record: { id: "experience_1", isCurrent: false },
        },
      ],
    });

    expect(locationPatch.operations[0]).toEqual({
      operation: "upsert_experience_record",
      record: { id: "experience_1", location: "Hamburg, Germany" },
    });
    expect(endingPatch.operations[0]).toEqual({
      operation: "upsert_experience_record",
      record: { id: "experience_1", isCurrent: false },
    });
  });

  test("keeps record upserts partial and accepts explicit clears", () => {
    const patchGroup = ProfileCopilotPatchGroupSchema.parse({
      id: "profile_patch_group_partial_records",
      summary: "Update existing cards",
      applyMode: "needs_review",
      operations: [
        {
          operation: "upsert_experience_record",
          record: {
            id: "experience_1",
            location: null,
            achievements: [],
          },
        },
        {
          operation: "upsert_education_record",
          record: { id: "education_1", summary: "Updated focus" },
        },
      ],
      createdAt: "2026-04-12T10:05:00.000Z",
    });

    expect(patchGroup.operations).toEqual([
      {
        operation: "upsert_experience_record",
        record: {
          id: "experience_1",
          location: null,
          achievements: [],
        },
      },
      {
        operation: "upsert_education_record",
        record: { id: "education_1", summary: "Updated focus" },
      },
    ]);
  });

  test("rejects record upserts with no changed fields", () => {
    const result = ProfileCopilotPatchGroupSchema.safeParse({
      id: "profile_patch_group_empty_record",
      summary: "No actual update",
      applyMode: "needs_review",
      operations: [
        {
          operation: "upsert_education_record",
          record: { id: "education_1" },
        },
      ],
      createdAt: "2026-04-12T10:05:00.000Z",
    });

    expect(result.success).toBe(false);
  });

  test("parses a complete duplicate-free education order", () => {
    const patchGroup = ProfileCopilotPatchGroupSchema.parse({
      id: "profile_patch_group_reorder_education",
      summary: "Reorder education",
      applyMode: "needs_review",
      operations: [
        {
          operation: "reorder_education_records",
          orderedRecordIds: ["education_2", "education_1"],
        },
      ],
      createdAt: "2026-04-12T10:05:00.000Z",
    });

    expect(patchGroup.operations[0]).toEqual({
      operation: "reorder_education_records",
      orderedRecordIds: ["education_2", "education_1"],
    });
    expect(
      ProfileCopilotPatchGroupSchema.safeParse({
        ...patchGroup,
        operations: [
          {
            operation: "reorder_education_records",
            orderedRecordIds: ["education_1", "education_1"],
          },
        ],
      }).success,
    ).toBe(false);
  });

  test("accepts explicit nullable and list clears but still rejects empty patches", () => {
    expect(
      ProfileIdentityPatchFieldsSchema.parse({ secondaryEmail: null }),
    ).toEqual({
      secondaryEmail: null,
    });
    expect(
      ProfileIdentityPatchFieldsSchema.parse({
        backupPhone: "+44 7700 900123",
      }),
    ).toEqual({
      backupPhone: "+44 7700 900123",
    });
    expect(
      ProfileIdentityPatchFieldsSchema.parse({ backupPhone: null }),
    ).toEqual({
      backupPhone: null,
    });
    expect(ProfileCoreListPatchFieldsSchema.parse({ skills: [] })).toEqual({
      skills: [],
    });

    expect(ProfileIdentityPatchFieldsSchema.safeParse({}).success).toBe(false);
    expect(ProfileCoreListPatchFieldsSchema.safeParse({}).success).toBe(false);
  });

  test("keeps omitted search-preference fields out of partial patches", () => {
    const patchGroup = ProfileCopilotPatchGroupSchema.parse({
      id: "profile_patch_group_approval_mode",
      summary: "Update approval mode",
      applyMode: "needs_review",
      operations: [
        {
          operation: "replace_search_preferences_fields",
          value: {
            approvalMode: "full_auto",
          },
        },
      ],
      createdAt: "2026-04-15T11:00:00.000Z",
    });

    const operation = patchGroup.operations[0];
    expect(operation).toEqual({
      operation: "replace_search_preferences_fields",
      value: { approvalMode: "full_auto" },
    });
    if (operation?.operation === "replace_search_preferences_fields") {
      expect(operation.value).toEqual({ approvalMode: "full_auto" });
    }
  });
});
