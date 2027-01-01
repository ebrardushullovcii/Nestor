import type { createPreferencesStore } from "@nestor/db/job-store";
import {
  type JobFinderSettings,
  type ApplicationApplyMode,
  DEFAULT_APPLICATION_APPLY_MODE,
  resolveDailyRunMinFit,
} from "@nestor/contracts";
import type {
  DailyRunSchedulerDeps,
  SchedulerOperations,
} from "./scheduler-state";
import type {
  SchedulerResources,
  SchedulerBindings,
} from "./scheduler-bindings";
import { bindSchedulerOperation } from "../cycle/scheduler-operation";

function readSettingsSync({
  preferences,
}: {
  preferences: ReturnType<typeof createPreferencesStore>;
}): JobFinderSettings {
  return preferences.settings.read();
}

async function readSettings({
  deps,
  readSettingsSync,
}: {
  deps: DailyRunSchedulerDeps;
  readSettingsSync: SchedulerOperations["readSettingsSync"];
}): Promise<JobFinderSettings> {
  return deps.readSettings ? await deps.readSettings() : readSettingsSync();
}

function readApplyMode({
  readSettingsSync,
}: {
  readSettingsSync: SchedulerOperations["readSettingsSync"];
}): ApplicationApplyMode {
  try {
    return (
      readSettingsSync().applicationAutomationMode ??
      DEFAULT_APPLICATION_APPLY_MODE
    );
  } catch {
    return DEFAULT_APPLICATION_APPLY_MODE;
  }
}

function readEffectiveMinFitSync(
  {
    readSettingsSync,
  }: { readSettingsSync: SchedulerOperations["readSettingsSync"] },
  scheduleMinFit: number | null | undefined,
): number {
  try {
    return resolveDailyRunMinFit(
      scheduleMinFit,
      readSettingsSync().aiBehavior?.jobSearch?.selectivity,
    );
  } catch {
    return resolveDailyRunMinFit(scheduleMinFit, undefined);
  }
}

export function bindSettingsOperations(
  resources: Pick<SchedulerResources, "preferences" | "deps">,
  operations: () => Pick<SchedulerBindings, "readSettingsSync">,
) {
  return {
    readSettingsSync: bindSchedulerOperation(readSettingsSync, () => ({
      preferences: resources.preferences,
    })),
    readSettings: bindSchedulerOperation(readSettings, () => ({
      deps: resources.deps,
      readSettingsSync: operations().readSettingsSync,
    })),
    readApplyMode: bindSchedulerOperation(readApplyMode, () => ({
      readSettingsSync: operations().readSettingsSync,
    })),
    readEffectiveMinFitSync: bindSchedulerOperation(
      readEffectiveMinFitSync,
      () => ({
        readSettingsSync: operations().readSettingsSync,
      }),
    ),
  };
}
