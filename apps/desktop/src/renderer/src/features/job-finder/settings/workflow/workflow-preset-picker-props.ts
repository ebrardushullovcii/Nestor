import type {
  JobFinderSettings,
  UpdateAiBehaviorInput,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";

import { type WorkflowPresetSurface } from "./workflow-presets";

export type WorkflowPresetPickerProps = {
  surface: WorkflowPresetSurface;
  settings?: JobFinderSettings | null;
  onUpdateApplicationDefaults?: (
    input: UpdateApplicationDefaultsInput,
  ) => Promise<boolean | void> | void;
  onUpdateAiBehavior?: (
    input: UpdateAiBehaviorInput,
  ) => Promise<boolean | void> | void;
  onUpdateWorkspaceBehavior?: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  className?: string;
};
