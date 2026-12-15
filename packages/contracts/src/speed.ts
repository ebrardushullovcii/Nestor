/**
 * How much the person lets Job Finder do at once: browser pages for search,
 * applications prepared together, pages kept open waiting on them, and fit
 * requests sent to the AI together.
 * Standard fits an 8 GB laptop and stays on par with Chrome for the same
 * pages; the others trade memory and AI limits for speed. Optional custom
 * counts let a person choose exact limits within the browser's real capacity.
 */
export const speedLevelValues = ["standard", "faster", "maximum"] as const;
// Plain values only, like job-finder-navigation.ts: the window imports them
// at startup. The schema lives in speed-schema.ts.
export type SpeedLevel = (typeof speedLevelValues)[number];

export interface SpeedLevelLimits {
  label: string;
  /** Pages a search reads in the browser at once. */
  searchPages: number;
  /** Applications prepared at once, never two on the same site. */
  applyAtOnce: number;
  /**
   * Ready pages and pages waiting on a step on the site kept open; older ones
   * close and refill on Open. A page waiting only on Needs you answers closes
   * once it can be refilled, since the person answers in Needs you.
   */
  waitingPages: number;
  /** Fit batches sent to the AI at once; network-bound, so no memory cost and the same at every level. */
  fitRequests: number;
}

/** Optional per-count overrides; null means use the active preset's value. */
export interface SpeedCustomLimits {
  searchPages: number | null;
  applyAtOnce: number | null;
  waitingPages: number | null;
}

export type SpeedCustomLimitsPatch = Partial<SpeedCustomLimits>;

export interface ResolvedSpeedLimits extends SpeedLevelLimits {
  level: SpeedLevel;
  custom: boolean;
}

/**
 * Embedded browser active working-tab ceiling shared across Search and Apply
 * (matches EMBEDDED_BROWSER_MAX_WORKING_TABS without pulling Zod into startup).
 */
export const SPEED_MAX_ACTIVE_BROWSER_TABS = 16;

/** Real, browser-supported ranges for optional exact counts. */
export const SPEED_LIMIT_BOUNDS = {
  /** Leaves headroom for simultaneous Apply workers and popups in the 16-tab browser. */
  searchPages: { min: 1, max: 10 },
  /** Matches ADR 0036 and the embedded browser's 16 active working tabs. */
  applyAtOnce: { min: 1, max: 16 },
  /** Zero closes finished forms after verified save; 40 stays safely under the 64-tab ceiling. */
  waitingPages: { min: 0, max: 40 },
} as const;

export const EMPTY_SPEED_CUSTOM_LIMITS: SpeedCustomLimits = {
  searchPages: null,
  applyAtOnce: null,
  waitingPages: null,
};

// Measured 2026-10-27 on nine real job-board pages: about 65 MB of private
// memory per page in Nestor's browser, 67 MB in plain Chromium.
export const MEMORY_PER_PAGE_MB = 65;

export const SPEED_LEVELS: Record<SpeedLevel, SpeedLevelLimits> = {
  standard: {
    label: "Standard",
    searchPages: 2,
    applyAtOnce: 4,
    waitingPages: 3,
    fitRequests: 16,
  },
  faster: {
    label: "Faster",
    searchPages: 4,
    applyAtOnce: 6,
    waitingPages: 6,
    fitRequests: 16,
  },
  maximum: {
    label: "Maximum",
    searchPages: 6,
    applyAtOnce: 8,
    waitingPages: 10,
    fitRequests: 16,
  },
};

function clampSpeedCount(
  value: number | null | undefined,
  fallback: number,
  bounds: { readonly min: number; readonly max: number },
): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.max(bounds.min, Math.min(bounds.max, value));
}

/** Pages open at the busiest moment for a given set of limits. */
export function speedLimitsPages(
  limits: Pick<SpeedLevelLimits, "searchPages" | "applyAtOnce" | "waitingPages">,
): number {
  const activePages = Math.min(
    SPEED_MAX_ACTIVE_BROWSER_TABS,
    limits.searchPages + limits.applyAtOnce,
  );
  return activePages + limits.waitingPages;
}

/** Pages open at the busiest moment: search, applications and waiting pages. */
export function speedLevelPages(level: SpeedLevel): number {
  return speedLimitsPages(SPEED_LEVELS[level]);
}

/** Standard unless the person chose another level. */
export function speedLevelOf(settings: {
  speedLevel?: SpeedLevel | undefined;
}): SpeedLevel {
  return settings.speedLevel ?? "standard";
}

/** True when any exact concurrency override is active. */
export function hasCustomSpeedLimits(settings: {
  speedLimits?: SpeedCustomLimitsPatch | null | undefined;
}): boolean {
  const custom = settings.speedLimits;
  if (!custom) return false;
  return (
    typeof custom.searchPages === "number" ||
    typeof custom.applyAtOnce === "number" ||
    typeof custom.waitingPages === "number"
  );
}

/** Effective limits combining the chosen preset with any saved exact counts. */
export function resolveSpeedLimits(settings: {
  speedLevel?: SpeedLevel | undefined;
  speedLimits?: SpeedCustomLimitsPatch | null | undefined;
}): ResolvedSpeedLimits {
  const level = speedLevelOf(settings);
  const base = SPEED_LEVELS[level];
  const overrides = settings.speedLimits;
  const searchPages = clampSpeedCount(
    overrides?.searchPages,
    base.searchPages,
    SPEED_LIMIT_BOUNDS.searchPages,
  );
  const applyAtOnce = clampSpeedCount(
    overrides?.applyAtOnce,
    base.applyAtOnce,
    SPEED_LIMIT_BOUNDS.applyAtOnce,
  );
  const waitingPages = clampSpeedCount(
    overrides?.waitingPages,
    base.waitingPages,
    SPEED_LIMIT_BOUNDS.waitingPages,
  );
  const custom = hasCustomSpeedLimits(settings);
  return {
    level,
    custom,
    label: custom ? "Custom" : base.label,
    searchPages,
    applyAtOnce,
    waitingPages,
    fitRequests: base.fitRequests,
  };
}
