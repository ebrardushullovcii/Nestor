import { useId } from "react";
import {
  AiBehaviorPreferenceSchema,
  CoverLetterPreferenceSchema,
  type AiApplyingBehavior,
  type CoverLetterPreference,
  type JobFinderSettings,
  type UpdateAiBehaviorInput,
} from "@nestor/contracts";

import { useAiBehaviorSliceSave } from "./settings-ai-behavior-draft";
import { SettingsSectionSaveControl } from "./settings-section-save-control";

import {
  SettingsEmployerPacing,
  useEmployerPacingDraft,
  useEmployerPacingField,
} from "./settings-employer-pacing";
import {
  ApplyingWritingChoices,
  CoverLetterStyle,
  ApplyingDeclarations,
} from "./settings-applying-writing-fields";
/**
 * What Job Finder writes while it fills in an application: cover letters,
 * written answers, and the declarations it may tick. It lives inside the
 * Applying section, under the send choice it belongs with; it used to be
 * a second group also titled "Applying" inside AI behavior.
 */

type ApplyingWritingSlice = {
  applying: AiApplyingBehavior;
  coverLetter: CoverLetterPreference;
};

function seedSlice(settings: JobFinderSettings): ApplyingWritingSlice {
  return {
    applying: AiBehaviorPreferenceSchema.parse(settings.aiBehavior ?? {})
      .applying,
    coverLetter: CoverLetterPreferenceSchema.parse(settings.coverLetter ?? {}),
  };
}

function toInput(slice: ApplyingWritingSlice): UpdateAiBehaviorInput {
  return {
    aiBehavior: { applying: slice.applying },
    coverLetter: {
      tone: slice.coverLetter.tone,
      length: slice.coverLetter.length,
      language: slice.coverLetter.language?.trim()
        ? slice.coverLetter.language.trim()
        : null,
      sample: slice.coverLetter.sample?.trim()
        ? slice.coverLetter.sample.trim()
        : null,
    },
  };
}

type ApplyingWritingProps = {
  onUpdateAiBehavior: (
    input: UpdateAiBehaviorInput,
    options?: { undo?: () => void },
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
};

function useApplyingWriting(props: ApplyingWritingProps) {
  const initialLimit = seedSlice(props.settings).applying
    .maxApplicationsPerEmployerPerWeek;
  const pacingDraft = useEmployerPacingDraft(initialLimit);
  const { pacingInput } = pacingDraft;
  const {
    cancelPendingTextSave,
    draft,
    edit,
    hasUnsavedChanges,
    saveState,
    sendTypedText,
  } = useAiBehaviorSliceSave({
    settings: props.settings,
    seed: seedSlice,
    toInput,
    onUpdateAiBehavior: props.onUpdateAiBehavior,
    anchorId: "settings-application-authority",
    label: "Applying",
    order: 4,
    saveLabel: "Save applying writing",
    failedMessage:
      "Applying writing was not saved. Retry before leaving this page.",
    savedMessage: "Applying writing saved.",
    undoneMessage: "Applying writing change undone.",
    validationError: pacingInput.error,
    validationDirtyReason:
      "Fix the weekly employer limit in Applying (must be 1–100 or blank)",
  });

  const editApplying = (
    next: (current: AiApplyingBehavior) => Partial<AiApplyingBehavior>,
    when: "now" | "after_typing" = "now",
  ) =>
    edit(
      (current) => ({
        ...current,
        applying: { ...current.applying, ...next(current.applying) },
      }),
      when,
    );
  const editCoverLetter = (
    next: Partial<CoverLetterPreference>,
    when: "now" | "after_typing" = "now",
  ) =>
    edit(
      (current) => ({
        ...current,
        coverLetter: { ...current.coverLetter, ...next },
      }),
      when,
    );

  const pacing = useEmployerPacingField({
    draftLimit: draft.applying.maxApplicationsPerEmployerPerWeek,
    pacingDraft,
    editApplying,
    cancelPendingTextSave,
    sendTypedText,
  });
  return {
    draft,
    hasUnsavedChanges,
    saveState,
    sendTypedText,
    editApplying,
    editCoverLetter,
    pacing,
  };
}

export function SettingsApplyingWritingSection(props: ApplyingWritingProps) {
  const toneId = useId();
  const lengthId = useId();
  const languageId = useId();
  const sampleId = useId();
  const pacingId = useId();
  const pacingHelpId = useId();
  const pacingErrorId = useId();

  const {
    draft,
    hasUnsavedChanges,
    saveState,
    sendTypedText,
    editApplying,
    editCoverLetter,
    pacing,
  } = useApplyingWriting(props);
  return (
    <div
      className="grid min-w-0 gap-3 border-t border-(--border) pt-4"
      data-testid="settings-ai-applying"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h4 className="font-semibold text-(--text-headline)">
            What it writes
          </h4>
          <p className="max-w-[72ch] text-(length:--text-description) leading-5 text-foreground-soft">
            How Nestor represents you, handles conflicts on jobs you pick, and
            writes while filling in an application. Changing permissions can
            automatically resume waiting applications and send them if you
            already allowed sending.
          </p>
        </div>
        <SettingsSectionSaveControl
          hasUnsavedChanges={hasUnsavedChanges}
          isSaveDisabled={Boolean(pacing.pacingInput.error)}
          onSave={() => void sendTypedText()}
          saveState={saveState}
          subject="applying writing"
          effect="Changes to permissions can resume waiting applications."
        />
      </div>

      <ApplyingWritingChoices
        applying={draft.applying}
        editApplying={editApplying}
      />
      <SettingsEmployerPacing
        field={pacing}
        ids={{ pacingId, pacingHelpId, pacingErrorId }}
      />
      <ApplyingDeclarations
        applying={draft.applying}
        editApplying={editApplying}
      />
      {draft.applying.coverLetterPolicy !== "never" ? (
        <CoverLetterStyle
          coverLetter={draft.coverLetter}
          editCoverLetter={editCoverLetter}
          sendTypedText={sendTypedText}
          ids={{ toneId, lengthId, languageId, sampleId }}
        />
      ) : null}
    </div>
  );
}
