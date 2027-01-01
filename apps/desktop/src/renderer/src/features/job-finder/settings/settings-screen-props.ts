import type {
  AppearanceTheme,
  DesktopBrowserState,
  JobFinderSettings,
  ResumeApproach,
  ResumeTemplateDefinition,
  UpdateAiBehaviorInput,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import type { ReactNode } from "react";
import type { SettingsSaveNote } from "./settings-footer";
import type { SettingsPaneId } from "./sections/settings-section-anchor";

export interface SettingsScreenProps {
  availableResumeTemplates: readonly ResumeTemplateDefinition[];
  browser: DesktopBrowserState | null;
  /** Above the open pane: a read or save the store could not do. */
  notice?: ReactNode;
  onResetWorkspace: () => void | Promise<boolean | void>;
  onSelectPane: (pane: SettingsPaneId) => void;
  // Scoped saves resolve false when the save did not commit; sections treat
  // that as a failure instead of showing a local saved message.
  onUpdateAppearanceTheme: (
    theme: AppearanceTheme,
  ) => Promise<boolean | void> | void;
  onUpdateAiBehavior: (
    input: UpdateAiBehaviorInput,
    options?: { undo?: () => void },
  ) => Promise<boolean | void> | void;
  onUpdateApplicationDefaults: (
    input: UpdateApplicationDefaultsInput,
  ) => Promise<boolean | void> | void;
  /** The resume level for newly shortlisted jobs, saved at once. */
  onUpdateResumeApproach?: (
    approach: ResumeApproach,
  ) => Promise<boolean | void> | void;
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  pane: SettingsPaneId;
  saveNote?: SettingsSaveNote;
  settings: JobFinderSettings;
}
