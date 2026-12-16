import {
  SPEED_LEVELS,
  resolveSpeedLimits,
  type ResolvedSpeedLimits,
} from "@nestor/contracts";
import { createPreferencesStore, type JobStore } from "@nestor/db/job-store";
import { getJobStore } from "../job-store";

const preferences = new WeakMap<
  JobStore,
  ReturnType<typeof createPreferencesStore>
>();

/**
 * The effective Speed limits (preset plus any saved exact overrides), read
 * from the job store whenever work is about to start, so a change in Settings
 * or through the Assistant applies right away. Standard when the store cannot
 * be read.
 */
export function currentSpeedLimits(): ResolvedSpeedLimits {
  try {
    const store = getJobStore();
    let settings = preferences.get(store);
    if (!settings) {
      settings = createPreferencesStore(store);
      preferences.set(store, settings);
    }
    return resolveSpeedLimits(settings.settings.read());
  } catch {
    return { ...SPEED_LEVELS.standard, level: "standard", custom: false };
  }
}
