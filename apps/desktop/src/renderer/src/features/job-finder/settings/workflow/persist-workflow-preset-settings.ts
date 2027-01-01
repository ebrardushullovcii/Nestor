import type { JobFinderSettings } from "@nestor/contracts";

import type { resolveWorkflowPresetPatch } from "./workflow-presets";

import type { WorkflowPresetPickerProps } from "./workflow-preset-picker-props";
type Bridge = Partial<typeof window.nestor> | undefined;

type PresetWrite = {
  props: WorkflowPresetPickerProps;
  nestor: Bridge;
  patch: ReturnType<typeof resolveWorkflowPresetPatch>;
  setLoadedSettings: (settings: JobFinderSettings) => void;
};

export async function persistWorkflowPresetSettings(write: PresetWrite) {
  await writeApplicationMode(write);
  await writeShortlistBehavior(write);
  await writeAiBehavior(write);
}

async function writeApplicationMode({
  props,
  nestor,
  patch,
  setLoadedSettings,
}: PresetWrite) {
  // 1. Application automation mode (Send for me / Fill in for me)
  if (props.onUpdateApplicationDefaults) {
    const saved = await props.onUpdateApplicationDefaults(
      patch.applicationDefaults,
    );
    if (saved === false) {
      throw new Error("Could not save application mode.");
    }
  } else if (nestor?.jobs?.run) {
    const updated = await nestor.jobs.run("patch_settings", {
      fields: {
        applicationAutomationMode:
          patch.applicationDefaults.applicationAutomationMode,
      },
    });
    if (updated && typeof updated === "object") {
      setLoadedSettings(updated);
    }
  }
}

async function writeShortlistBehavior({
  props,
  nestor,
  patch,
  setLoadedSettings,
}: PresetWrite) {
  // 2. Write resumes on shortlist (only when the preset sets it, e.g. Curated high-craft)
  if (patch.workspaceBehavior) {
    if (props.onUpdateWorkspaceBehavior) {
      const saved = await props.onUpdateWorkspaceBehavior(
        patch.workspaceBehavior,
      );
      if (saved === false) {
        throw new Error("Could not save resume shortlist setting.");
      }
    } else if (nestor?.jobs?.run) {
      const updated = await nestor.jobs.run("patch_settings", {
        fields: {
          writeResumesOnShortlist:
            patch.workspaceBehavior.writeResumesOnShortlist,
        },
      });
      if (updated && typeof updated === "object") {
        setLoadedSettings(updated);
      }
    }
  }
}

async function writeAiBehavior({
  props,
  nestor,
  patch,
  setLoadedSettings,
}: PresetWrite) {
  // 3. Search selectivity + resume tailoring level (preserving Settings choice when asked)
  if (props.onUpdateAiBehavior) {
    const saved = await props.onUpdateAiBehavior(patch.aiBehavior);
    if (saved === false) {
      throw new Error("Could not save search selectivity or resume level.");
    }
  } else if (nestor?.jobs?.run) {
    if (patch.resumeApproach) {
      const approachResult = await nestor.jobs.run("set_resume_approach", {
        approach: patch.resumeApproach,
      });
      if (approachResult?.settings) {
        setLoadedSettings(approachResult.settings);
      }
    }
    const selectivity = patch.aiBehavior.aiBehavior?.jobSearch?.selectivity;
    if (selectivity) {
      const updated = await nestor.jobs.run("patch_settings", {
        fields: {
          "aiBehavior.jobSearch.selectivity": selectivity,
        },
      });
      if (updated && typeof updated === "object") {
        setLoadedSettings(updated);
      }
    }
  }
}
