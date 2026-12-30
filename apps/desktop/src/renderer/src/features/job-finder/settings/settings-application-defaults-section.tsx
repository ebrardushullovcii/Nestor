import { JOB_FINDER_SETTINGS_SECTIONS } from "@nestor/contracts";
import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  JOB_FINDER_ROUTE_PATHS,
  SETTINGS_RESUME_LEVEL_ANCHOR_ID,
} from "../shared/job-finder-route-hrefs";
import type {
  JobFinderSettings,
  ResumeApproach,
  ResumeTemplateDefinition,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { FormSelect } from "../shared/form-select";
import { ResumeThemePicker } from "./resume-theme-picker";
import { useRegisterSettingsDirtySection } from "./settings-dirty-sections";
import { SettingsSectionHeading } from "./settings-section-heading";
import { SettingsSectionSaveControl } from "./settings-section-save-control";
import { SettingsRow } from "@renderer/components/settings-row";
import { SettingsWriteOnShortlist } from "./settings-write-on-shortlist";
import { SettingsResumeLevel } from "./settings-resume-level";
import {
  hasOutstandingSectionChanges,
  useSettingsSectionSave,
} from "./settings-section-save";

/**
 * Every resume choice in one place: the level new jobs are written at
 * (Original, Light, Tailored, Aggressive), the template and font of the
 * PDF, and whether a resume starts writing when a job is shortlisted. They
 * were split between Profile and Settings, and people could not find the
 * level. Each choice saves the moment it is picked; the Save button remains
 * only to retry a failed template or font save.
 */

const SETTINGS_RESUME_LOOK_LABEL =
  JOB_FINDER_SETTINGS_SECTIONS["application-defaults"].label;

const fontPresetOptions: ReadonlyArray<{
  description: string;
  label: string;
  value: JobFinderSettings["fontPreset"];
}> = [
  {
    description:
      "Clean, compact, and the safest default for high-volume applications.",
    label: "Clean sans",
    value: "inter_requisite",
  },
  {
    description:
      "A stronger display look that keeps more personality in the final PDF.",
    label: "Display sans",
    value: "space_grotesk_display",
  },
];

interface SettingsApplicationDefaultsSectionProps {
  availableResumeTemplates: readonly ResumeTemplateDefinition[];
  headingId: string;
  onUpdateApplicationDefaults: (
    input: UpdateApplicationDefaultsInput,
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
  /** Saves the resume level for newly shortlisted jobs at once. */
  onUpdateResumeApproach?: (
    approach: ResumeApproach,
  ) => Promise<boolean | void> | void;
  /** Saves the resume-writing switch at once. */
  onUpdateWorkspaceBehavior?: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
}

function useResumeLook({
  availableResumeTemplates,
  onUpdateApplicationDefaults,
  settings,
}: SettingsApplicationDefaultsSectionProps) {
  const [draftFontPreset, setDraftFontPreset] = useState(settings.fontPreset);
  const [draftResumeTemplateId, setDraftResumeTemplateId] = useState(
    settings.resumeTemplateId,
  );
  const { resetSectionSave, runSectionSave, saveState } =
    useSettingsSectionSave();

  useEffect(() => {
    setDraftFontPreset(settings.fontPreset);
  }, [settings.fontPreset]);

  useEffect(() => {
    setDraftResumeTemplateId(settings.resumeTemplateId);
  }, [settings.resumeTemplateId]);

  const displayResumeTemplates = useMemo(
    () =>
      availableResumeTemplates.map((template) =>
        template.visualTags?.some((tag) => tag === "Experienced professional")
          ? {
              ...template,
              visualTags: template.visualTags.map((tag) =>
                tag === "Experienced professional" ? "Experienced" : tag,
              ),
            }
          : template,
      ),
    [availableResumeTemplates],
  );

  const isSavePending = saveState.status === "saving";
  // Picks save at once; only a failed save is left outstanding to retry.
  const hasUnsavedChanges =
    saveState.status === "failed" &&
    (draftFontPreset !== settings.fontPreset ||
      draftResumeTemplateId !== settings.resumeTemplateId);
  const isFontPresetOption = (
    value: string,
  ): value is JobFinderSettings["fontPreset"] =>
    fontPresetOptions.some((fontPreset) => fontPreset.value === value);
  const isResumeTemplateOption = (
    value: string,
  ): value is JobFinderSettings["resumeTemplateId"] =>
    availableResumeTemplates.some((template) => template.id === value);
  const selectedFontPreset = fontPresetOptions.find(
    (fontPreset) => fontPreset.value === draftFontPreset,
  );
  const saveResumeLook = (
    fontPreset = draftFontPreset,
    resumeTemplateId = draftResumeTemplateId,
  ): Promise<boolean> => {
    if (isSavePending) {
      return Promise.resolve(false);
    }
    return runSectionSave({
      execute: () =>
        onUpdateApplicationDefaults({
          fontPreset,
          resumeTemplateId,
        }),
      failedMessage:
        "Resume look was not saved. Retry before leaving this page.",
      savedMessage: "Resume look saved.",
    });
  };
  const pickFontPreset = (value: string) => {
    if (isSavePending || !isFontPresetOption(value)) return;
    setDraftFontPreset(value);
    resetSectionSave();
    void saveResumeLook(value, draftResumeTemplateId);
  };
  const pickResumeTemplate = (value: string) => {
    if (isSavePending || !isResumeTemplateOption(value)) return;
    setDraftResumeTemplateId(value);
    resetSectionSave();
    void saveResumeLook(draftFontPreset, value);
  };

  useRegisterSettingsDirtySection({
    anchorId: "settings-application-defaults",
    isDirty: hasOutstandingSectionChanges(hasUnsavedChanges, saveState),
    isSaving: isSavePending,
    label: SETTINGS_RESUME_LOOK_LABEL,
    onSave: () => saveResumeLook(),
    order: 2,
    saveLabel: "Save resume look",
  });

  return {
    draftFontPreset,
    draftResumeTemplateId,
    saveState,
    displayResumeTemplates,
    isSavePending,
    hasUnsavedChanges,
    selectedFontPreset,
    saveResumeLook,
    pickFontPreset,
    pickResumeTemplate,
  };
}

export function SettingsApplicationDefaultsSection(
  props: SettingsApplicationDefaultsSectionProps,
) {
  const {
    headingId,
    settings,
    onUpdateWorkspaceBehavior,
    onUpdateResumeApproach,
  } = props;
  const fontPresetId = useId();
  const resumeTemplateLabelId = useId();
  const look = useResumeLook(props);
  const {
    draftFontPreset,
    draftResumeTemplateId,
    saveState,
    displayResumeTemplates,
    isSavePending,
    hasUnsavedChanges,
    selectedFontPreset,
    saveResumeLook,
    pickFontPreset,
    pickResumeTemplate,
  } = look;
  return (
    <section className="grid min-w-0 content-start gap-4">
      <SettingsSectionHeading
        description={
          <>
            How far each new job’s resume may go from yours, and how it looks.
            The template is the default for new tailored resumes. The font
            applies to every generated resume, and changing it means approving
            existing drafts again. Your files are in{" "}
            <Link
              className="text-(--link) underline underline-offset-2 hover:text-(--link-hover)"
              to={JOB_FINDER_ROUTE_PATHS.profile}
            >
              Profile
            </Link>
            .
          </>
        }
        id={headingId}
        title={SETTINGS_RESUME_LOOK_LABEL}
      >
        <SettingsSectionSaveControl
          hasUnsavedChanges={hasUnsavedChanges}
          onSave={() => void saveResumeLook()}
          saveState={saveState}
          subject="resume look"
          effect="Template changes apply to new drafts. Font changes apply to all generated resumes."
        />
      </SettingsSectionHeading>

      {onUpdateResumeApproach ? (
        <div
          className="grid min-w-0 gap-2 border-t border-(--border) pt-4 outline-none"
          id={SETTINGS_RESUME_LEVEL_ANCHOR_ID}
          tabIndex={-1}
        >
          <div className="grid min-w-0 gap-1">
            <h4 className="text-(length:--text-body) font-medium text-foreground">
              Resume level
            </h4>
            <p className="max-w-[70ch] text-(length:--text-small) leading-5 text-foreground-soft">
              The level new shortlisted jobs use. You can still change one job’s
              level on Shortlisted.
            </p>
          </div>
          <SettingsResumeLevel
            onUpdateResumeApproach={onUpdateResumeApproach}
            settings={settings}
          />
        </div>
      ) : null}

      <div className="grid min-w-0 gap-2 border-t border-(--border) pt-4">
        <h4
          className="text-(length:--text-body) font-medium text-foreground"
          id={resumeTemplateLabelId}
        >
          Default resume template
        </h4>
        <ResumeThemePicker
          disabled={isSavePending}
          labelledBy={resumeTemplateLabelId}
          onChange={pickResumeTemplate}
          selectedThemeId={draftResumeTemplateId}
          themes={displayResumeTemplates}
        />
      </div>

      <div className="grid min-w-0 border-t border-(--border) pt-4">
        <SettingsRow
          control={
            <div className="w-64 max-w-full">
              <FormSelect
                disabled={isSavePending}
                onValueChange={pickFontPreset}
                options={fontPresetOptions.map((fontPreset) => ({
                  label: fontPreset.label,
                  value: fontPreset.value,
                }))}
                placeholder="Select font"
                triggerId={fontPresetId}
                value={draftFontPreset}
              />
            </div>
          }
          description={
            <>
              The font pairing for exported resumes. It changes how the PDF
              looks, not the wording. {selectedFontPreset?.description ?? ""}
            </>
          }
          label={<label htmlFor={fontPresetId}>Resume font</label>}
        />
      </div>
      {onUpdateWorkspaceBehavior ? (
        <SettingsWriteOnShortlist
          onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
          settings={settings}
        />
      ) : null}
    </section>
  );
}
