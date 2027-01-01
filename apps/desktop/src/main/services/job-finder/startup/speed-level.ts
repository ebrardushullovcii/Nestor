import {
  SPEED_LEVELS,
  resolveSpeedLimits,
  type ResolvedSpeedLimits,
} from "@nestor/contracts";
import { createPreferencesStore, type JobStore } from "@nestor/db/job-store";
import { getJobStore } from "../../job-store";

interface CachedSpeedState {
  settings: ReturnType<typeof createPreferencesStore>;
  cached: ResolvedSpeedLimits | null;
}

const speedStates = new WeakMap<JobStore, CachedSpeedState>();

/**
 * The effective Speed limits (preset plus any saved exact overrides), cached
 * per job store and invalidated immediately on any settings change or reset so
 * changes in Settings or through the Assistant apply right away without
 * repeating SQLite reads and schema parses on every queue pump.
 */
export function currentSpeedLimits(): ResolvedSpeedLimits {
  try {
    const store = getJobStore();
    let state = speedStates.get(store);
    if (!state) {
      state = {
        settings: createPreferencesStore(store),
        cached: null,
      };
      const entry = state;
      store.onChange((change) => {
        if (change.cause === "settings") {
          entry.cached = null;
        }
      });
      speedStates.set(store, state);
    }
    if (!state.cached) {
      state.cached = resolveSpeedLimits(state.settings.settings.read());
    }
    return { ...state.cached };
  } catch {
    return { ...SPEED_LEVELS.standard, level: "standard", custom: false };
  }
}
