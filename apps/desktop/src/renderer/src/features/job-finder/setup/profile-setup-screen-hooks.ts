import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import type {
  CandidateProfile,
  JobSearchPreferences,
  ProfileSetupState,
  ResumeImportFieldCandidateSummary,
} from "@nestor/contracts";
import type { ProfileBackgroundArrays } from "../profile/profile-field-array-types";
import {
  buildSearchPreferencesPayload,
  createProfileEditorValues,
  createSearchPreferencesEditorValues,
  hasProfileDraftChanges,
  hasSearchPreferencesDraftChanges,
  type ProfileEditorValues,
  type SearchPreferencesEditorValues,
} from "../profile/profile-editor";
import { buildDraftAwareSetupReviewItems } from "../profile/profile-setup-screen-helpers";
import { buildProfileSetupPayload } from "./profile-setup-screen-actions";

export const backgroundMergedNoticeMessage =
  "Profile was updated in the background. Your unsaved edits were kept; review the merged fields before saving.";
export const backgroundConflictNoticeMessage =
  "Changes were made in the background that could not be merged with your unsaved edits. Discard your edits to load the latest saved data, or save to overwrite the background changes.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Exact root names of every useFieldArray subscription this hook creates.
// RHF re-publishes each root with a bare values payload whenever array state
// resyncs (mount, canonical reseeds), which must never read as a user edit;
// see the draft-edit subscription in useProfileSetupForms.
const FIELD_ARRAY_ROOT_NAMES = new Set([
  "eligibility.limitedWorkPermissions",
  "records.experiences",
  "records.education",
  "records.certifications",
  "projects",
  "links",
  "languages",
  "proofBank",
]);

// Structural row mutations ARE genuine user edits even though the root resync
// channel stays filtered. These screens consume exactly these two mutators
// (append/remove — no reorder UI exists here), so wrapping them at the hook
// boundary yields exactly one signal per user invocation while mount/reseed
// resyncs keep flowing through the raw, filtered channel.
const FIELD_ARRAY_USER_MUTATORS = ["append", "remove"] as const;

function wrapFieldArrayStructuralMutators<TFieldArray>(
  fieldArray: TFieldArray,
  notifyDraftEdited: () => void,
): TFieldArray {
  let wrapped = { ...fieldArray };
  for (const mutator of FIELD_ARRAY_USER_MUTATORS) {
    const original = (wrapped as Record<string, unknown>)[mutator];
    if (typeof original !== "function") {
      continue;
    }
    const replacement = (...args: unknown[]) => {
      const result = (original as (...fnArgs: unknown[]) => unknown)(...args);
      notifyDraftEdited();
      return result;
    };
    wrapped = {
      ...wrapped,
      [mutator]: replacement,
    } as TFieldArray;
  }
  return wrapped;
}

function hasDirtySignal(dirtyShape: unknown): boolean {
  if (dirtyShape === true) {
    return true;
  }

  if (Array.isArray(dirtyShape)) {
    return dirtyShape.some((entry) => hasDirtySignal(entry));
  }

  if (isRecord(dirtyShape)) {
    return Object.values(dirtyShape).some((entry) => hasDirtySignal(entry));
  }

  return false;
}

function stableRecordId(value: unknown): string | null {
  if (!isRecord(value)) {
    return null;
  }

  const id = value.id;

  return typeof id === "string" && id.trim().length > 0 ? id : null;
}

export type DirtyEditorMergeOutcome =
  | { status: "merged"; value: unknown }
  | { status: "conflict"; reason: string };

type ProfileEditorSurface = "profile" | "preferences";
type BackgroundConflictSurfaces = Record<ProfileEditorSurface, boolean>;

// Notice shown when one surface resolves its own background update: while any
// other surface still has an outstanding conflict, keep surfacing the conflict
// instruction so the visible choice matches the actual background state
// instead of a stale "merged successfully" message.
function resolvedBackgroundMergeNotice(
  otherSurfaceConflicted: boolean,
  resolvedNotice: string | null,
): string | null {
  return otherSurfaceConflicted
    ? backgroundConflictNoticeMessage
    : resolvedNotice;
}

// Overlay the user's dirty draft values onto freshly built canonical editor
// values so a meaningful background update adopts every untouched field while
// dirty fields keep the user's exact input. Applied per leaf because RHF's
// own keepDirtyValues reset overlays whole subtrees whenever any nested field
// is dirty, which would resurrect stale untouched sibling values under a
// partially edited section.
//
// Arrays of records merge by stable id: dirty rows are mapped by id onto the
// incoming canonical order, so reorders and appends stay safe and a removed
// id can never resurrect as a sparse ghost row. Any unmatchable shape — a
// dirty record missing from the incoming data, duplicate or invalid ids, or
// a dirty list whose rows are not id-bearing records — fails the whole merge
// atomically so callers can keep the local draft untouched.
function overlayDirtyEditorPaths(
  incoming: unknown,
  draft: unknown,
  dirtyShape: unknown,
): DirtyEditorMergeOutcome {
  if (dirtyShape === true) {
    return draft !== undefined
      ? { status: "merged", value: draft }
      : {
          status: "conflict",
          reason: "The edited value is no longer present.",
        };
  }

  if (Array.isArray(dirtyShape)) {
    if (!Array.isArray(incoming) || !Array.isArray(draft)) {
      return {
        status: "conflict",
        reason: "An edited list changed shape in the background.",
      };
    }

    const incomingRows = incoming as unknown[];
    const draftRows = draft as unknown[];
    type DirtyRowMatch = {
      id: string;
      draftRow: unknown;
      rowDirtyShape: unknown;
    };
    const dirtyRows: DirtyRowMatch[] = [];

    for (const [index, rowDirtyShape] of dirtyShape.entries()) {
      if (!hasDirtySignal(rowDirtyShape)) {
        continue;
      }

      const draftRow = draftRows[index];
      const id = stableRecordId(draftRow);

      if (id === null) {
        return {
          status: "conflict",
          reason: "An edited list row cannot be matched safely.",
        };
      }

      dirtyRows.push({ id, draftRow, rowDirtyShape });
    }

    if (dirtyRows.length === 0) {
      return { status: "merged", value: incoming };
    }

    const incomingRowById = new Map<string, unknown>();
    const incomingIds = new Set<string>();

    for (const row of incomingRows) {
      const id = stableRecordId(row);

      if (id === null || incomingIds.has(id)) {
        return {
          status: "conflict",
          reason: "Background list rows cannot be identified uniquely.",
        };
      }

      incomingIds.add(id);
      incomingRowById.set(id, row);
    }

    const mergedRowById = new Map<string, unknown>();

    for (const dirtyRow of dirtyRows) {
      if (mergedRowById.has(dirtyRow.id)) {
        return {
          status: "conflict",
          reason: "Edited list rows cannot be identified uniquely.",
        };
      }

      const incomingRow = incomingRowById.get(dirtyRow.id);

      if (!incomingIds.has(dirtyRow.id) || incomingRow === undefined) {
        return {
          status: "conflict",
          reason: "An edited record no longer exists in the background data.",
        };
      }

      const rowOutcome = overlayDirtyEditorPaths(
        incomingRow,
        dirtyRow.draftRow,
        dirtyRow.rowDirtyShape,
      );

      if (rowOutcome.status === "conflict") {
        return rowOutcome;
      }

      mergedRowById.set(dirtyRow.id, rowOutcome.value);
    }

    const mergedRows = incomingRows.map((row) => {
      const id = stableRecordId(row);
      const mergedRow = id === null ? undefined : mergedRowById.get(id);

      return mergedRow === undefined ? row : mergedRow;
    });

    return { status: "merged", value: mergedRows };
  }

  if (!isRecord(dirtyShape)) {
    return { status: "merged", value: incoming };
  }

  if (!isRecord(incoming)) {
    return {
      status: "conflict",
      reason: "An edited field changed shape in the background.",
    };
  }

  const merged: Record<string, unknown> = { ...incoming };
  const draftRecord: Record<string, unknown> = isRecord(draft) ? draft : {};

  for (const [key, fieldDirtyShape] of Object.entries(dirtyShape)) {
    const fieldOutcome = overlayDirtyEditorPaths(
      incoming[key],
      draftRecord[key],
      fieldDirtyShape,
    );

    if (fieldOutcome.status === "conflict") {
      return fieldOutcome;
    }

    merged[key] = fieldOutcome.value;
  }

  return { status: "merged", value: merged };
}

export function mergeDirtyEditorValues<TValue>(
  incomingValues: TValue,
  draftValues: TValue,
  dirtyFields: unknown,
): DirtyEditorMergeOutcome {
  const outcome = overlayDirtyEditorPaths(
    incomingValues,
    draftValues,
    dirtyFields,
  );

  return outcome.status === "merged"
    ? { status: "merged", value: outcome.value as TValue }
    : outcome;
}

function buildOrderedContentFingerprint(value: unknown): string {
  return JSON.stringify(value) ?? "undefined";
}

function profileEditorDirtyFields(dirtyFields: unknown): unknown {
  // Permissions are one compared-and-replaced value, not id-bearing records.
  // RHF can mark removal of its last row with an empty dirty array; preserve
  // that structural edit instead of adopting the saved list again.
  if (
    isRecord(dirtyFields) &&
    isRecord(dirtyFields.eligibility) &&
    Array.isArray(dirtyFields.eligibility.limitedWorkPermissions)
  ) {
    return {
      ...dirtyFields,
      eligibility: { ...dirtyFields.eligibility, limitedWorkPermissions: true },
    };
  }
  return dirtyFields;
}

/** A background edit to a dirty value needs a choice, never a silent overwrite. */
function conflictsWithDirtyEdit(
  before: unknown,
  incoming: unknown,
  draft: unknown,
  dirty: unknown,
  ownSave?: unknown,
): boolean {
  if (dirty === true)
    return (
      JSON.stringify(before) !== JSON.stringify(incoming) &&
      JSON.stringify(incoming) !== JSON.stringify(draft) &&
      JSON.stringify(incoming) !== JSON.stringify(ownSave)
    );
  if (!dirty || typeof dirty !== "object") return false;
  if (Array.isArray(dirty) && Array.isArray(draft)) {
    const draftRows: unknown[] = draft;
    const rowFor = (rows: unknown, id: string | null): unknown =>
      id && Array.isArray(rows)
        ? rows.find((row: unknown) => stableRecordId(row) === id)
        : undefined;
    return dirty.some((child: unknown, index) => {
      const row = draftRows[index];
      const id = stableRecordId(row);
      return conflictsWithDirtyEdit(
        rowFor(before, id),
        rowFor(incoming, id),
        row,
        child,
        rowFor(ownSave, id),
      );
    });
  }
  const value = (row: unknown, key: string) =>
    row && typeof row === "object"
      ? (row as Record<string, unknown>)[key]
      : undefined;
  return Object.entries(dirty).some(([key, child]) =>
    conflictsWithDirtyEdit(
      value(before, key),
      value(incoming, key),
      value(draft, key),
      child,
      value(ownSave, key),
    ),
  );
}

export function useProfileSetupForms(input: {
  latestResumeImportReviewCandidates: readonly ResumeImportFieldCandidateSummary[];
  onDraftEdited?: () => void;
  profile: CandidateProfile;
  profileSetupState: ProfileSetupState;
  searchPreferences: JobSearchPreferences;
}) {
  const [validationMessage, setValidationMessage] = useState<string | null>(
    null,
  );
  // One non-error status notice per surface while a background canonical
  // update was merged under kept dirty edits.
  const [backgroundMergeNotice, setBackgroundMergeNotice] = useState<
    string | null
  >(null);
  // An aborted merge marks its own editor surface conflicted until the draft
  // is discarded, an own-save echo lands, or a later snapshot adopts cleanly.
  // Tracking is per surface because one surface can resolve while the other
  // stays conflicted; the combined flag keeps the discard-and-reload
  // affordance visible whenever any conflict is outstanding.
  const [backgroundConflictSurfaces, setBackgroundConflictSurfaces] =
    useState<BackgroundConflictSurfaces>({
      preferences: false,
      profile: false,
    });
  const backgroundConflictSurfacesRef = useRef<BackgroundConflictSurfaces>({
    preferences: false,
    profile: false,
  });
  // Ref-first update so effects running in the same commit read the other
  // surface's conflict state without waiting for a render.
  const applyBackgroundConflictSurface = useCallback(
    (surface: ProfileEditorSurface, active: boolean) => {
      const next = {
        ...backgroundConflictSurfacesRef.current,
        [surface]: active,
      };
      backgroundConflictSurfacesRef.current = next;
      setBackgroundConflictSurfaces(next);
    },
    [],
  );
  const latestProfileRef = useRef(input.profile);
  const latestSearchPreferencesRef = useRef(input.searchPreferences);
  // Canonical-content fingerprints for the values each form currently owns.
  // Every background workspace action commits a full snapshot, so profile and
  // searchPreferences arrive with a new object identity even when nothing in
  // them changed; content fingerprints, not identity, decide when a form may
  // be reseeded so unrelated commits cannot erase dirty drafts.
  // Computed on the first render only: as useRef arguments they were
  // rebuilt on every render (six walks of the profile and of every saved
  // source) and thrown away, about 40 ms per Profile tab switch.
  const [initialFingerprints] = useState(() => ({
    profile: buildOrderedContentFingerprint(input.profile),
    reviewCandidates: buildOrderedContentFingerprint(
      input.latestResumeImportReviewCandidates,
    ),
    searchPreferences: buildOrderedContentFingerprint(input.searchPreferences),
  }));
  const loadedProfileContentFingerprintRef = useRef(
    initialFingerprints.profile,
  );
  const loadedReviewCandidatesContentFingerprintRef = useRef(
    initialFingerprints.reviewCandidates,
  );
  const loadedSearchPreferencesContentFingerprintRef = useRef(
    initialFingerprints.searchPreferences,
  );
  // Seen-fingerprints advance on every effect run (including conflicted
  // merges) so repeated snapshots cannot re-trigger handling, while the
  // loaded-fingerprints above only move when a form actually adopts content.
  const seenProfileContentFingerprintRef = useRef(initialFingerprints.profile);
  const seenReviewCandidatesContentFingerprintRef = useRef(
    initialFingerprints.reviewCandidates,
  );
  const seenSearchPreferencesContentFingerprintRef = useRef(
    initialFingerprints.searchPreferences,
  );
  // The newest canonical values seen from the workspace. Screens save against
  // these, so own-save echo detection matches the payload the save emitted
  // even when earlier background updates were left unmerged.
  const pendingCanonicalProfileRef = useRef(input.profile);
  const pendingCanonicalReviewCandidatesRef = useRef(
    input.latestResumeImportReviewCandidates,
  );
  const pendingCanonicalSearchPreferencesRef = useRef(input.searchPreferences);
  const currentProfileBaseline = latestProfileRef.current;
  const currentSearchPreferencesBaseline = latestSearchPreferencesRef.current;
  const profileForm = useForm<ProfileEditorValues>({
    defaultValues: createProfileEditorValues(
      input.profile,
      input.latestResumeImportReviewCandidates,
    ),
  });
  const preferencesForm = useForm<SearchPreferencesEditorValues>({
    defaultValues: createSearchPreferencesEditorValues(input.searchPreferences),
  });

  const ownSaveRef = useRef<{
    profile: CandidateProfile | null;
    preferences: JobSearchPreferences | null;
  }>({ profile: null, preferences: null });
  // Tracks the latest save still in flight even if the person keeps typing
  // before its echo arrives (which clears `ownSaveRef` so the echo cannot
  // wipe newer typing, yet must not be mistaken for a background conflict).
  const inFlightOwnSaveRef = useRef<{
    profile: CandidateProfile | null;
    preferences: JobSearchPreferences | null;
  }>({ profile: null, preferences: null });
  const markOwnSave = (
    profile: CandidateProfile,
    preferences: JobSearchPreferences,
  ) => {
    ownSaveRef.current = { profile, preferences };
    inFlightOwnSaveRef.current = { profile, preferences };
  };
  const clearOwnSave = (
    profile: CandidateProfile,
    preferences: JobSearchPreferences,
  ) => {
    if (ownSaveRef.current.profile === profile) ownSaveRef.current.profile = null;
    if (ownSaveRef.current.preferences === preferences)
      ownSaveRef.current.preferences = null;
    if (inFlightOwnSaveRef.current.profile === profile)
      inFlightOwnSaveRef.current.profile = null;
    if (inFlightOwnSaveRef.current.preferences === preferences)
      inFlightOwnSaveRef.current.preferences = null;
  };

  // Raised only around this hook's own canonical reseeds as defense in depth
  // for synchronous reset notifications; the name filter below carries the
  // primary semantics.
  const suppressDraftEditSignalRef = useRef(false);
  const runWithoutDraftEditSignal = useCallback(<T>(run: () => T): T => {
    suppressDraftEditSignalRef.current = true;
    try {
      return run();
    } finally {
      suppressDraftEditSignalRef.current = false;
    }
  }, []);

  // Every user-authored value mutation — including edits made while the
  // surface was already dirty, when no dirty transition fires — must retire
  // any exact-request save retry captured before the edit (see the shell
  // controller).
  //
  // Event-filtering semantics (verified against RHF 7.71.2 internals):
  // - Registered-input changes publish {name: "<leaf.path>", type: "change",
  //   values} → counts; blur-only events publish no values payload.
  // - Programmatic user actions (list editors, "use story" fills) publish
  //   {name, values} plus form-state keys → counts.
  // - Each useFieldArray effect publishes a bare {name: <arrayRoot>, values}
  //   whenever RHF resyncs array state: on mount, after every canonical
  //   reseed (resets update the array subject), and after structural row
  //   operations. Those emissions carry no user keystroke behind them on the
  //   reseed paths and arrive asynchronously (outside any suppression
  //   window), so exact array-root names are filtered out. Genuine edits
  //   inside rows carry deeper leaf names ("projects.0.title"), which never
  //   equal a root.
  // - reset()/unregister() publish values with no name at all → filtered.
  useEffect(() => {
    const unsubscribeProfile = profileForm.watch((_values, info) => {
      if (
        suppressDraftEditSignalRef.current ||
        typeof info.name !== "string" ||
        FIELD_ARRAY_ROOT_NAMES.has(info.name)
      ) {
        return;
      }
      ownSaveRef.current = { profile: null, preferences: null };
      input.onDraftEdited?.();
    });
    const unsubscribePreferences = preferencesForm.watch((_values, info) => {
      if (
        suppressDraftEditSignalRef.current ||
        typeof info.name !== "string" ||
        FIELD_ARRAY_ROOT_NAMES.has(info.name)
      ) {
        return;
      }
      ownSaveRef.current = { profile: null, preferences: null };
      input.onDraftEdited?.();
    });

    return () => {
      unsubscribeProfile.unsubscribe();
      unsubscribePreferences.unsubscribe();
    };
  }, [input.onDraftEdited, preferencesForm, profileForm]);

  const limitedPermissionArray = useFieldArray({
    control: profileForm.control,
    name: "eligibility.limitedWorkPermissions",
    keyName: "fieldKey",
  });
  const experienceArray = useFieldArray({
    control: profileForm.control,
    name: "records.experiences",
    keyName: "fieldKey",
  });
  const educationArray = useFieldArray({
    control: profileForm.control,
    name: "records.education",
    keyName: "fieldKey",
  });
  const certificationArray = useFieldArray({
    control: profileForm.control,
    name: "records.certifications",
    keyName: "fieldKey",
  });
  const projectArray = useFieldArray({
    control: profileForm.control,
    name: "projects",
    keyName: "fieldKey",
  });
  const linkArray = useFieldArray({
    control: profileForm.control,
    name: "links",
    keyName: "fieldKey",
  });
  const languageArray = useFieldArray({
    control: profileForm.control,
    name: "languages",
    keyName: "fieldKey",
  });
  const proofBankArray = useFieldArray({
    control: profileForm.control,
    name: "proofBank",
    keyName: "fieldKey",
  });
  const wrapUserFieldArray = <TFieldArray>(
    fieldArray: TFieldArray,
  ): TFieldArray =>
    wrapFieldArrayStructuralMutators(fieldArray, () => {
      if (!suppressDraftEditSignalRef.current) {
        ownSaveRef.current = { profile: null, preferences: null };
        input.onDraftEdited?.();
      }
    });
  const backgroundArrays: ProfileBackgroundArrays = {
    limitedPermissionArray: wrapUserFieldArray(limitedPermissionArray),
    certificationArray: wrapUserFieldArray(certificationArray),
    educationArray: wrapUserFieldArray(educationArray),
    languageArray: wrapUserFieldArray(languageArray),
    linkArray: wrapUserFieldArray(linkArray),
    proofBankArray: wrapUserFieldArray(proofBankArray),
    projectArray: wrapUserFieldArray(projectArray),
  };

  const [
    identityValues,
    summaryValues,
    narrativeValues,
    skillGroupValues,
    profileSkillValues,
    eligibilityValues,
    applicationIdentityValues,
    experienceValues,
    educationValues,
    certificationValues,
    projectValues,
    linkValues,
    languageValues,
    proofBankValues,
  ] = useWatch({
    control: profileForm.control,
    name: [
      "identity",
      "summary",
      "narrative",
      "skillGroups",
      "profileSkills",
      "eligibility",
      "applicationIdentity",
      "records.experiences",
      "records.education",
      "records.certifications",
      "projects",
      "links",
      "languages",
      "proofBank",
    ],
  });
  const [
    targetRoles,
    jobFamilies,
    seniorityLevels,
    employmentTypes,
    locations,
    excludedLocations,
    targetIndustries,
    targetCompanyStages,
    companyWhitelist,
    companyBlacklist,
    workModes,
    tailoringMode,
    minimumSalaryUsd,
    targetSalaryUsd,
    salaryCurrency,
    compensationInterval,
    compensationBasis,
    compensationTaxBasis,
  ] = useWatch({
    control: preferencesForm.control,
    name: [
      "targetRoles",
      "jobFamilies",
      "seniorityLevels",
      "employmentTypes",
      "locations",
      "excludedLocations",
      "targetIndustries",
      "targetCompanyStages",
      "companyWhitelist",
      "companyBlacklist",
      "workModes",
      "tailoringMode",
      "minimumSalaryUsd",
      "targetSalaryUsd",
      "salaryCurrency",
      "compensationInterval",
      "compensationBasis",
      "compensationTaxBasis",
    ],
  });
  const draftProfileResult = useMemo(
    () =>
      buildProfileSetupPayload(currentProfileBaseline, profileForm.getValues()),
    [
      applicationIdentityValues,
      certificationValues,
      currentProfileBaseline,
      educationValues,
      eligibilityValues,
      experienceValues,
      identityValues,
      languageValues,
      linkValues,
      narrativeValues,
      profileForm,
      profileSkillValues,
      proofBankValues,
      projectValues,
      skillGroupValues,
      summaryValues,
    ],
  );
  const draftPreferencesResult = useMemo(
    () =>
      buildSearchPreferencesPayload(
        currentSearchPreferencesBaseline,
        preferencesForm.getValues(),
      ),
    [
      companyBlacklist,
      companyWhitelist,
      compensationBasis,
      compensationInterval,
      compensationTaxBasis,
      currentSearchPreferencesBaseline,
      employmentTypes,
      excludedLocations,
      jobFamilies,
      locations,
      minimumSalaryUsd,
      preferencesForm,
      salaryCurrency,
      seniorityLevels,
      tailoringMode,
      targetCompanyStages,
      targetIndustries,
      targetRoles,
      targetSalaryUsd,
      workModes,
    ],
  );
  const draftProfile = draftProfileResult.payload ?? currentProfileBaseline;
  const draftSearchPreferences =
    draftPreferencesResult.payload ?? currentSearchPreferencesBaseline;
  const hasUnsavedChanges =
    profileForm.formState.isDirty ||
    preferencesForm.formState.isDirty ||
    hasProfileDraftChanges(
      currentProfileBaseline,
      draftProfileResult.payload,
    ) ||
    hasSearchPreferencesDraftChanges(
      currentSearchPreferencesBaseline,
      draftPreferencesResult.payload,
    );
  const hasUserDraftChanges =
    profileForm.formState.isDirty || preferencesForm.formState.isDirty;
  const draftAwareReviewItems = useMemo(
    () =>
      buildDraftAwareSetupReviewItems({
        currentProfile: currentProfileBaseline,
        currentSearchPreferences: currentSearchPreferencesBaseline,
        draftProfile,
        draftSearchPreferences,
        reviewItems: input.profileSetupState.reviewItems,
      }),
    [
      currentProfileBaseline,
      currentSearchPreferencesBaseline,
      draftProfile,
      draftSearchPreferences,
      input.profileSetupState.reviewItems,
    ],
  );

  useEffect(() => {
    const incomingProfileFingerprint = buildOrderedContentFingerprint(
      input.profile,
    );
    const incomingCandidatesFingerprint = buildOrderedContentFingerprint(
      input.latestResumeImportReviewCandidates,
    );
    const profileChangedSinceSeen =
      incomingProfileFingerprint !== seenProfileContentFingerprintRef.current;
    const candidatesChangedSinceSeen =
      incomingCandidatesFingerprint !==
      seenReviewCandidatesContentFingerprintRef.current;
    // Own-save echo detection runs first, even when canonical content
    // changed. Screens build their save payload against the newest canonical
    // they have seen, so the echo is matched against both the loaded baseline
    // and that pending canonical before anything else decides.
    const draftValues = profileForm.getValues();
    const savedDraftPayload = buildProfileSetupPayload(
      latestProfileRef.current,
      draftValues,
    ).payload;
    const pendingCanonicalPayload = buildProfileSetupPayload(
      pendingCanonicalProfileRef.current,
      draftValues,
    ).payload;
    const savedDraftEchoFingerprints = new Set(
      [savedDraftPayload, pendingCanonicalPayload]
        .filter((payload) => payload !== undefined)
        .map((payload) => buildOrderedContentFingerprint(payload)),
    );
    const ownProfile = ownSaveRef.current.profile;
    const ownProfileOverlay = ownProfile
      ? mergeDirtyEditorValues(
          createProfileEditorValues(
            input.profile,
            input.latestResumeImportReviewCandidates,
          ),
          createProfileEditorValues(
            ownProfile,
            input.latestResumeImportReviewCandidates,
          ),
          profileForm.formState.dirtyFields,
        )
      : null;
    const isSavedProfileDraftEcho =
      profileForm.formState.isDirty &&
      (savedDraftEchoFingerprints.has(incomingProfileFingerprint) ||
        (profileChangedSinceSeen &&
          ownProfileOverlay?.status === "merged" &&
          buildOrderedContentFingerprint(ownProfileOverlay.value) ===
            buildOrderedContentFingerprint(
              createProfileEditorValues(
                input.profile,
                input.latestResumeImportReviewCandidates,
              ),
            )));

    // Seen/pending trackers advance on every path; loaded fingerprints and
    // the save baseline only advance when a form actually adopts content.
    seenProfileContentFingerprintRef.current = incomingProfileFingerprint;
    seenReviewCandidatesContentFingerprintRef.current =
      incomingCandidatesFingerprint;
    pendingCanonicalProfileRef.current = input.profile;
    pendingCanonicalReviewCandidatesRef.current =
      input.latestResumeImportReviewCandidates;

    if (isSavedProfileDraftEcho) {
      ownSaveRef.current.profile = null;
      inFlightOwnSaveRef.current.profile = null;
      latestProfileRef.current = input.profile;
      loadedProfileContentFingerprintRef.current = incomingProfileFingerprint;
      loadedReviewCandidatesContentFingerprintRef.current =
        incomingCandidatesFingerprint;
      runWithoutDraftEditSignal(() =>
        profileForm.reset(
          createProfileEditorValues(
            input.profile,
            input.latestResumeImportReviewCandidates,
          ),
        ),
      );
      applyBackgroundConflictSurface("profile", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.preferences,
          null,
        ),
      );
      return;
    }

    if (!profileChangedSinceSeen && !candidatesChangedSinceSeen) {
      return;
    }

    if (!profileForm.formState.isDirty) {
      ownSaveRef.current.profile = null;
      inFlightOwnSaveRef.current.profile = null;
      latestProfileRef.current = input.profile;
      loadedProfileContentFingerprintRef.current = incomingProfileFingerprint;
      loadedReviewCandidatesContentFingerprintRef.current =
        incomingCandidatesFingerprint;
      runWithoutDraftEditSignal(() =>
        profileForm.reset(
          createProfileEditorValues(
            input.profile,
            input.latestResumeImportReviewCandidates,
          ),
        ),
      );
      applyBackgroundConflictSurface("profile", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.preferences,
          null,
        ),
      );
      return;
    }

    // Meaningful external update while dirty: merge the fresh canonical
    // editor values under the kept dirty edits.
    const dirtyProfileFields = profileEditorDirtyFields(
      profileForm.formState.dirtyFields,
    );
    const incomingEditorValues = createProfileEditorValues(
      input.profile,
      input.latestResumeImportReviewCandidates,
    );
    const mergeOutcome = mergeDirtyEditorValues(
      incomingEditorValues,
      draftValues,
      dirtyProfileFields,
    );

    if (
      mergeOutcome.status === "conflict" ||
      conflictsWithDirtyEdit(
        createProfileEditorValues(
          latestProfileRef.current,
          input.latestResumeImportReviewCandidates,
        ),
        incomingEditorValues,
        draftValues,
        dirtyProfileFields,
        inFlightOwnSaveRef.current.profile
          ? createProfileEditorValues(
              inFlightOwnSaveRef.current.profile,
              input.latestResumeImportReviewCandidates,
            )
          : undefined,
      )
    ) {
      // Atomic abort: keep every local value, keep the previous baseline for
      // stale-save protection, and leave dirty guards untouched. The surface
      // is marked conflicted so the discard-and-reload affordance appears and
      // a later Save is checked against the pre-conflict baseline.
      applyBackgroundConflictSurface("profile", true);
      setBackgroundMergeNotice(backgroundConflictNoticeMessage);
      return;
    }

    const mergedDraftUnchanged =
      buildOrderedContentFingerprint(mergeOutcome.value) ===
      buildOrderedContentFingerprint(draftValues);
    inFlightOwnSaveRef.current.profile = null;
    latestProfileRef.current = input.profile;
    loadedProfileContentFingerprintRef.current = incomingProfileFingerprint;
    loadedReviewCandidatesContentFingerprintRef.current =
      incomingCandidatesFingerprint;
    runWithoutDraftEditSignal(() =>
      profileForm.reset(mergeOutcome.value as ProfileEditorValues, {
        keepDirty: true,
      }),
    );
    applyBackgroundConflictSurface("profile", false);
    setValidationMessage(null);
    if (profileChangedSinceSeen || !mergedDraftUnchanged) {
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.preferences,
          backgroundMergedNoticeMessage,
        ),
      );
    }
  }, [
    applyBackgroundConflictSurface,
    input.latestResumeImportReviewCandidates,
    input.profile,
    profileForm,
  ]);

  useEffect(() => {
    const incomingPreferencesFingerprint = buildOrderedContentFingerprint(
      input.searchPreferences,
    );
    const preferencesChangedSinceSeen =
      incomingPreferencesFingerprint !==
      seenSearchPreferencesContentFingerprintRef.current;
    // Only an edited form can be echoing its own save. Building and checking
    // both payloads cost 30-45 ms on every visit to Profile, edited or not.
    const draftPreferencesValues = preferencesForm.getValues();
    const isEchoOfSavedPayload = () => {
      const savedPreferencesPayload = buildSearchPreferencesPayload(
        latestSearchPreferencesRef.current,
        draftPreferencesValues,
      ).payload;
      const pendingCanonicalPreferencesPayload = buildSearchPreferencesPayload(
        pendingCanonicalSearchPreferencesRef.current,
        draftPreferencesValues,
      ).payload;
      return [savedPreferencesPayload, pendingCanonicalPreferencesPayload]
        .filter((payload) => payload !== undefined)
        .some(
          (payload) =>
            buildOrderedContentFingerprint(payload) ===
            incomingPreferencesFingerprint,
        );
    };
    const ownPreferences = ownSaveRef.current.preferences;
    const ownPreferencesOverlay = ownPreferences
      ? mergeDirtyEditorValues(
          createSearchPreferencesEditorValues(input.searchPreferences),
          createSearchPreferencesEditorValues(ownPreferences),
          preferencesForm.formState.dirtyFields,
        )
      : null;
    const isSavedPreferencesDraftEcho =
      preferencesForm.formState.isDirty &&
      (isEchoOfSavedPayload() ||
        (preferencesChangedSinceSeen &&
          ownPreferencesOverlay?.status === "merged" &&
          buildOrderedContentFingerprint(ownPreferencesOverlay.value) ===
            buildOrderedContentFingerprint(
              createSearchPreferencesEditorValues(input.searchPreferences),
            )));

    seenSearchPreferencesContentFingerprintRef.current =
      incomingPreferencesFingerprint;
    pendingCanonicalSearchPreferencesRef.current = input.searchPreferences;

    if (isSavedPreferencesDraftEcho) {
      ownSaveRef.current.preferences = null;
      inFlightOwnSaveRef.current.preferences = null;
      latestSearchPreferencesRef.current = input.searchPreferences;
      loadedSearchPreferencesContentFingerprintRef.current =
        incomingPreferencesFingerprint;
      runWithoutDraftEditSignal(() =>
        preferencesForm.reset(
          createSearchPreferencesEditorValues(input.searchPreferences),
        ),
      );
      applyBackgroundConflictSurface("preferences", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.profile,
          null,
        ),
      );
      return;
    }

    if (!preferencesChangedSinceSeen) {
      return;
    }

    if (!preferencesForm.formState.isDirty) {
      ownSaveRef.current.preferences = null;
      inFlightOwnSaveRef.current.preferences = null;
      latestSearchPreferencesRef.current = input.searchPreferences;
      loadedSearchPreferencesContentFingerprintRef.current =
        incomingPreferencesFingerprint;
      runWithoutDraftEditSignal(() =>
        preferencesForm.reset(
          createSearchPreferencesEditorValues(input.searchPreferences),
        ),
      );
      applyBackgroundConflictSurface("preferences", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.profile,
          null,
        ),
      );
      return;
    }

    const incomingPreferencesValues = createSearchPreferencesEditorValues(
      input.searchPreferences,
    );
    const preferencesMergeOutcome = mergeDirtyEditorValues(
      incomingPreferencesValues,
      draftPreferencesValues,
      preferencesForm.formState.dirtyFields,
    );

    if (
      preferencesMergeOutcome.status === "conflict" ||
      conflictsWithDirtyEdit(
        createSearchPreferencesEditorValues(latestSearchPreferencesRef.current),
        incomingPreferencesValues,
        draftPreferencesValues,
        preferencesForm.formState.dirtyFields,
        inFlightOwnSaveRef.current.preferences
          ? createSearchPreferencesEditorValues(
              inFlightOwnSaveRef.current.preferences,
            )
          : undefined,
      )
    ) {
      applyBackgroundConflictSurface("preferences", true);
      setBackgroundMergeNotice(backgroundConflictNoticeMessage);
      return;
    }

    inFlightOwnSaveRef.current.preferences = null;
    latestSearchPreferencesRef.current = input.searchPreferences;
    loadedSearchPreferencesContentFingerprintRef.current =
      incomingPreferencesFingerprint;
    runWithoutDraftEditSignal(() =>
      preferencesForm.reset(
        preferencesMergeOutcome.value as SearchPreferencesEditorValues,
        { keepDirty: true },
      ),
    );
    applyBackgroundConflictSurface("preferences", false);
    setValidationMessage(null);
    setBackgroundMergeNotice(
      resolvedBackgroundMergeNotice(
        backgroundConflictSurfacesRef.current.profile,
        backgroundMergedNoticeMessage,
      ),
    );
  }, [
    applyBackgroundConflictSurface,
    input.searchPreferences,
    preferencesForm,
  ]);

  // Clear dirty state after a successful save whose normalized values already
  // matched the canonical store (e.g. whitespace-only edits), where no new
  // canonical snapshot arrives to trigger the echo effect above.
  const reconcileOwnSave = (
    profile: CandidateProfile,
    preferences: JobSearchPreferences,
  ) => {
    if (
      ownSaveRef.current.profile === profile &&
      profileForm.formState.isDirty &&
      buildOrderedContentFingerprint(profile) ===
        buildOrderedContentFingerprint(pendingCanonicalProfileRef.current)
    ) {
      ownSaveRef.current.profile = null;
      inFlightOwnSaveRef.current.profile = null;
      latestProfileRef.current = pendingCanonicalProfileRef.current;
      loadedProfileContentFingerprintRef.current =
        buildOrderedContentFingerprint(pendingCanonicalProfileRef.current);
      loadedReviewCandidatesContentFingerprintRef.current =
        buildOrderedContentFingerprint(
          pendingCanonicalReviewCandidatesRef.current,
        );
      runWithoutDraftEditSignal(() =>
        profileForm.reset(
          createProfileEditorValues(
            pendingCanonicalProfileRef.current,
            pendingCanonicalReviewCandidatesRef.current,
          ),
        ),
      );
      applyBackgroundConflictSurface("profile", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.preferences,
          null,
        ),
      );
    }
    if (
      ownSaveRef.current.preferences === preferences &&
      preferencesForm.formState.isDirty &&
      buildOrderedContentFingerprint(preferences) ===
        buildOrderedContentFingerprint(
          pendingCanonicalSearchPreferencesRef.current,
        )
    ) {
      ownSaveRef.current.preferences = null;
      inFlightOwnSaveRef.current.preferences = null;
      latestSearchPreferencesRef.current =
        pendingCanonicalSearchPreferencesRef.current;
      loadedSearchPreferencesContentFingerprintRef.current =
        buildOrderedContentFingerprint(
          pendingCanonicalSearchPreferencesRef.current,
        );
      runWithoutDraftEditSignal(() =>
        preferencesForm.reset(
          createSearchPreferencesEditorValues(
            pendingCanonicalSearchPreferencesRef.current,
          ),
        ),
      );
      applyBackgroundConflictSurface("preferences", false);
      setValidationMessage(null);
      setBackgroundMergeNotice(
        resolvedBackgroundMergeNotice(
          backgroundConflictSurfacesRef.current.profile,
          null,
        ),
      );
    }
  };

  // Explicit recovery for an unresolved background conflict: drop every
  // editor-owned draft value and reseed both forms from the newest canonical
  // props, advancing baselines and loaded fingerprints exactly like the
  // clean-adoption path so later identical snapshots cannot re-trigger
  // handling. Saving instead remains possible and now means a deliberate
  // overwrite stated in the conflict notice.
  function discardEditsAndReloadCanonical() {
    ownSaveRef.current = { profile: null, preferences: null };
    inFlightOwnSaveRef.current = { profile: null, preferences: null };
    runWithoutDraftEditSignal(() =>
      profileForm.reset(
        createProfileEditorValues(
          input.profile,
          input.latestResumeImportReviewCandidates,
        ),
      ),
    );
    latestProfileRef.current = input.profile;
    loadedProfileContentFingerprintRef.current = buildOrderedContentFingerprint(
      input.profile,
    );
    loadedReviewCandidatesContentFingerprintRef.current =
      buildOrderedContentFingerprint(input.latestResumeImportReviewCandidates);

    runWithoutDraftEditSignal(() =>
      preferencesForm.reset(
        createSearchPreferencesEditorValues(input.searchPreferences),
      ),
    );
    latestSearchPreferencesRef.current = input.searchPreferences;
    loadedSearchPreferencesContentFingerprintRef.current =
      buildOrderedContentFingerprint(input.searchPreferences);

    applyBackgroundConflictSurface("profile", false);
    applyBackgroundConflictSurface("preferences", false);
    setValidationMessage(null);
    setBackgroundMergeNotice(null);
  }

  const hasBackgroundConflict =
    backgroundConflictSurfaces.preferences ||
    backgroundConflictSurfaces.profile;

  return {
    backgroundArrays,
    clearOwnSave,
    markOwnSave,
    reconcileOwnSave,
    /**
     * The profile and goals the form's draft was built on: the newest values
     * the form adopted, which stay put while a conflicting background change
     * is held back. A save must be checked against these, not the newest
     * store values, or a held-back change would be overwritten.
     */
    saveBaseline: () => ({
      profile: latestProfileRef.current,
      goals: latestSearchPreferencesRef.current,
    }),
    backgroundMergeNotice,
    discardEditsAndReloadCanonical,
    draftAwareReviewItems,
    draftProfile,
    draftSearchPreferences,
    experienceArray: wrapUserFieldArray(experienceArray),
    hasBackgroundConflict,
    hasUserDraftChanges,
    hasUnsavedChanges,
    preferencesForm,
    profileForm,
    setValidationMessage,
    validationMessage,
  };
}
