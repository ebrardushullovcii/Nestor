import {
  JobFinderSettingsSchema,
  JobSearchPreferencesSchema,
  ProfileCopilotMessageSchema,
  ProfileRevisionSchema,
  ResumeDocumentBundleSchema,
  ResumeImportFieldCandidateSchema,
  ResumeImportRunSchema,
  resumeImportAnswer,
  type CandidateProfile,
} from "@nestor/contracts";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { createSavedAnswersStore } from "../../needs-you/answers/saved/saved-answers";
import { createPreferencesStore } from "../../profile/preferences-store";
import { createProfileWorkspace } from "../../profile-workspace/profile-workspace";
import type { JobStore } from "../../shared/store";
import {
  parse,
  readRows,
  type LegacyWorkspace,
} from "./legacy-workspace-source";
import { backfillProofBankProvenance } from "../migrations/proof-bank-backfill";

/** Restore saved preferences field by field, keeping newer choices. */
function restoreDefaults(
  current: unknown,
  defaults: unknown,
  incoming: unknown,
): unknown {
  if (incoming === undefined) return current;
  if (JSON.stringify(current) === JSON.stringify(defaults)) return incoming;
  const record = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  if (!record(current) || !record(defaults) || !record(incoming))
    return current;
  return Object.fromEntries(
    [...new Set([...Object.keys(current), ...Object.keys(incoming)])].map(
      (key) => [
        key,
        restoreDefaults(current[key], defaults[key], incoming[key]),
      ],
    ),
  );
}

/** What a new file starts with, to tell a choice from an untouched default. */
export function readDefaults(store: JobStore) {
  const prefs = createPreferencesStore(store);
  return {
    goals: prefs.goals.read(),
    settings: prefs.settings.read(),
    profile: createProfileWorkspace(store).profile.read(),
  };
}

/** Returns whether this store had no profile of its own yet. */
export function importPerson(
  store: JobStore,
  legacy: LegacyWorkspace,
  defaults: ReturnType<typeof readDefaults>,
): boolean {
  const { state, profile, goals, settings } = legacy;
  const personal = createProfileWorkspace(store);
  const current = personal.profile.read();
  const emptyProfile =
    JSON.stringify({ ...current, id: "" }) ===
    JSON.stringify({ ...defaults.profile, id: "" });
  if (profile && emptyProfile) {
    personal.profile.replace(profile);
    backfillProofBankProvenance(store.db);
  }
  if (goals)
    personal.preferences.goals.replace(
      parse(
        JobSearchPreferencesSchema,
        restoreDefaults(
          personal.preferences.goals.read(),
          defaults.goals,
          goals,
        ),
      ),
    );
  if (settings)
    personal.preferences.settings.replace(
      parse(
        JobFinderSettingsSchema,
        restoreDefaults(
          personal.preferences.settings.read(),
          defaults.settings,
          settings,
        ),
      ),
    );
  if (
    state("profile_setup_state") !== undefined &&
    !store.sql("SELECT 1 FROM profile_setup").get()
  )
    personal.writeSetup(state("profile_setup_state"));
  if (profile) importAnswers(store, profile);
  return emptyProfile;
}

function importAnswers(store: JobStore, profile: CandidateProfile): void {
  const answers = createSavedAnswersStore(store);
  for (const [field, value] of Object.entries(profile.answerBank)) {
    const descriptor = resumeImportAnswer(field);
    if (
      descriptor &&
      typeof value === "string" &&
      value.trim() &&
      !answers.get({ key: descriptor.key })
    )
      answers.upsert({
        ...descriptor,
        prompt: field.replace(/[A-Z]/gu, (c) => ` ${c.toLowerCase()}`),
        answer: value,
      });
  }
  for (const answer of profile.answerBank.customAnswers) {
    const key = `legacy:${answer.id}`;
    const country = answer.applicationScope?.hiringCountry ?? "";
    const scoped = Boolean(answer.applicationScope);
    const validCountry = /^[a-z]{2}$/iu.test(country) ? country : "";
    if (answers.get({ key, scope: { country: validCountry } })) continue;
    answers.upsert({
      key,
      kind: answer.kind,
      label: answer.label,
      prompt: answer.question,
      answer: answer.answer,
      scope: { country: validCountry },
      roleFamilies: answer.roleFamilies,
      proofEntryIds: answer.proofEntryIds,
      optionFallback: answer.optionFallback,
      // A legacy location string is not proof of a country or field binding.
      needsConfirmation:
        answer.needsConfirmation ||
        (scoped &&
          (!validCountry ||
            Boolean(answer.applicationScope?.currentFieldBinding))),
    });
  }
}

export function copyProfileRows(source: DatabaseSync, store: JobStore): void {
  function copy<T extends { id: string }>(
    from: string,
    to: string,
    schema: { parse(value: unknown): T },
    fields: (row: T) => Record<string, SQLInputValue>,
  ) {
    for (const row of readRows(source, from, schema)) {
      const values = { id: row.id, ...fields(row), value: JSON.stringify(row) };
      store
        .sql(
          `INSERT OR IGNORE INTO ${to}(${Object.keys(values).join(",")}) VALUES(${Object.keys(
            values,
          )
            .map(() => "?")
            .join(",")})`,
        )
        .run(...Object.values(values));
    }
  }
  copy(
    "resume_import_runs",
    "profile_import_runs",
    ResumeImportRunSchema,
    (r) => ({
      source_resume_id: r.sourceResumeId,
      status: r.status,
      started_at: r.startedAt,
    }),
  );
  copy(
    "resume_import_document_bundles",
    "profile_import_documents",
    ResumeDocumentBundleSchema,
    (r) => ({
      run_id: r.runId,
      source_resume_id: r.sourceResumeId,
      created_at: r.createdAt,
    }),
  );
  copy(
    "resume_import_field_candidates",
    "profile_import_candidates",
    ResumeImportFieldCandidateSchema,
    (r) => ({
      run_id: r.runId,
      resolution: r.resolution,
      created_at: r.createdAt,
    }),
  );
  copy(
    "profile_copilot_messages",
    "profile_messages",
    ProfileCopilotMessageSchema,
    (r) => ({ created_at: r.createdAt, role: r.role }),
  );
  copy("profile_revisions", "profile_history", ProfileRevisionSchema, (r) => ({
    created_at: r.createdAt,
    sequence: r.sequence,
    trigger: r.trigger,
  }));
}
