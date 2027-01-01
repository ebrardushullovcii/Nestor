import { SettingsAiBehaviorSection } from "./ai/settings-ai-behavior-section";
import { SettingsAiProviderSection } from "./ai/settings-ai-provider-section";
import { SettingsAppDeviceSection } from "./sections/settings-app-device-section";
import { SettingsApplicationDefaultsSection } from "./applying/settings-application-defaults-section";
import { SettingsApplyModeSection } from "./applying/settings-apply-mode-section";
import { SettingsApplyingWritingSection } from "./applying/settings-applying-writing-section";

import { SettingsRuntimeSummary } from "./settings-runtime-summary";

import { SettingsSectionHeading } from "./sections/settings-section-heading";
import { SettingsSupportControls } from "./sections/settings-support-controls";

import type { SettingsScreenProps } from "./settings-screen-props";
import { SettingsWorkspaceControls } from "./sections/settings-workspace-controls";
import { WorkflowPresetPicker } from "./workflow/workflow-preset-picker";

/** A section below another in the same pane: a hairline, never a box. */
const NEXT_SECTION_CLASS =
  "mt-5 min-w-0 border-t border-(--border) pt-5 outline-none";

export function SettingsAiPane({
  settings,
  onUpdateAiBehavior,
}: SettingsScreenProps) {
  return (
    <section
      aria-label="AI behavior"
      className="min-w-0 outline-none"
      id="settings-ai-behavior"
      tabIndex={-1}
    >
      <SettingsAiProviderSection />
      <SettingsAiBehaviorSection
        onUpdateAiBehavior={onUpdateAiBehavior}
        settings={settings}
      />
    </section>
  );
}

export function SettingsResumePane(props: SettingsScreenProps) {
  const {
    settings,
    onUpdateApplicationDefaults,
    onUpdateResumeApproach,
    onUpdateWorkspaceBehavior,
  } = props;
  return (
    <section
      aria-labelledby="settings-application-defaults-heading"
      className="min-w-0 outline-none"
      id="settings-application-defaults"
      tabIndex={-1}
    >
      <SettingsApplicationDefaultsSection
        availableResumeTemplates={props.availableResumeTemplates}
        headingId="settings-application-defaults-heading"
        onUpdateApplicationDefaults={onUpdateApplicationDefaults}
        {...(onUpdateResumeApproach ? { onUpdateResumeApproach } : {})}
        onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
        settings={settings}
      />
    </section>
  );
}

export function SettingsApplyingPane({
  settings,
  onUpdateAiBehavior,
  onUpdateApplicationDefaults,
  onUpdateWorkspaceBehavior,
}: SettingsScreenProps) {
  return (
    <section
      aria-labelledby="settings-application-authority-heading"
      className="min-w-0 outline-none"
      id="settings-application-authority"
      tabIndex={-1}
    >
      <SettingsApplyModeSection
        salaryDisclosure={settings.salaryDisclosure ?? "pause_for_user"}
        onSaveSalaryDisclosure={async (salaryDisclosure) => {
          const saved = await onUpdateApplicationDefaults({
            salaryDisclosure,
          });
          if (saved === false) throw new Error("Your pay choice did not save.");
        }}
        convertSalaryCurrency={settings.convertSalaryCurrency !== false}
        onSaveConvertSalaryCurrency={async (convertSalaryCurrency) => {
          const saved = await onUpdateApplicationDefaults({
            convertSalaryCurrency,
          });
          if (saved === false)
            throw new Error("Your currency conversion choice did not save.");
        }}
        headingId="settings-application-authority-heading"
        mode={settings.applicationAutomationMode ?? "confirm_before_submit"}
        topSlot={
          <WorkflowPresetPicker
            onUpdateAiBehavior={onUpdateAiBehavior}
            onUpdateApplicationDefaults={onUpdateApplicationDefaults}
            onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
            settings={settings}
            surface="settings"
          />
        }
        onSave={async (input) => {
          const saved = await onUpdateApplicationDefaults({
            applicationAutomationMode: input.mode,
          });
          if (saved === false) {
            throw new Error("The application mode did not save.");
          }
        }}
      >
        <SettingsApplyingWritingSection
          onUpdateAiBehavior={onUpdateAiBehavior}
          settings={settings}
        />
      </SettingsApplyModeSection>
    </section>
  );
}

export function SettingsDevicePane({
  settingsProps: props,
  reset: handleResetWorkspace,
}: {
  settingsProps: SettingsScreenProps;
  reset: () => Promise<boolean | void>;
}) {
  const { settings, onUpdateWorkspaceBehavior } = props;
  return (
    <>
      <section
        aria-labelledby="settings-app-device-heading"
        className="min-w-0 outline-none"
        id="settings-app-device"
        tabIndex={-1}
      >
        <SettingsAppDeviceSection
          headingId="settings-app-device-heading"
          onUpdateAppearanceTheme={props.onUpdateAppearanceTheme}
          onUpdateWorkspaceBehavior={onUpdateWorkspaceBehavior}
          settings={settings}
        />
      </section>
      <section
        aria-labelledby="settings-diagnostics-heading"
        className={NEXT_SECTION_CLASS}
        id="settings-diagnostics"
        tabIndex={-1}
      >
        <div className="grid min-w-0 gap-4">
          <SettingsSectionHeading
            description="What's running right now, and a report to send if something goes wrong."
            id="settings-diagnostics-heading"
            title="Diagnostics"
          />
          <div className="grid min-w-0">
            <SettingsRuntimeSummary
              browser={props.browser}
              settings={settings}
            />
            <SettingsSupportControls />
          </div>
        </div>
      </section>
      <section
        aria-labelledby="settings-danger-zone-heading"
        className={NEXT_SECTION_CLASS}
        id="settings-danger-zone"
        tabIndex={-1}
      >
        <div className="grid min-w-0 gap-4">
          <SettingsSectionHeading
            description="Your workspace and resume stay on this device until you choose to reset them."
            id="settings-danger-zone-heading"
            title="Delete everything"
          />
          <SettingsWorkspaceControls onResetWorkspace={handleResetWorkspace} />
        </div>
      </section>
    </>
  );
}
