import {
  AiBehaviorPreferenceSchema,
  JOB_FIT_BANDS,
  resolveDailyRunMinFit,
  writesResumesOnShortlist,
  type DailyRunState,
  type JobFinderSettings,
  type ResumeApproach,
  type UpdateAiBehaviorInput,
  type UpdateApplicationDefaultsInput,
  type UpdateDailyRunInput,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";

export type WorkflowPresetId = "apply_at_scale" | "curated_high_craft";
export type WorkflowPresetSurface = "onboarding" | "settings";

interface WorkflowPresetDefinition {
  id: WorkflowPresetId;
  title: string;
  tagline: string;
  description: string;
  /** The description in one short sentence, for Settings. */
  summary: string;
  highlights: (surface: WorkflowPresetSurface) => readonly string[];
}

export const WORKFLOW_PRESETS: readonly WorkflowPresetDefinition[] = [
  {
    id: "apply_at_scale",
    title: "Apply at scale (minimal effort)",
    tagline: "Daily autopilot",
    description:
      "Search daily, tailor automatically, and send strong and good matches while pausing only when a site genuinely needs you.",
    summary:
      "Finds, tailors and sends every day. Stops only when a site needs you.",
    highlights: (surface) => [
      "Send for me",
      "Daily run on",
      `Good (${JOB_FIT_BANDS.good}+)`,
      surface === "settings"
        ? "Keeps your current resume level"
        : "Tailored resumes",
    ],
  },
  {
    id: "curated_high_craft",
    title: "Careful review (review before sending)",
    tagline: "Review every step",
    description:
      "Focus on top matches, review each tailored resume’s changes in Shortlisted, and let Nestor fill forms for you to press Send.",
    summary: "You check each resume, Nestor fills the form, you press Send.",
    highlights: () => [
      "Fill in for me",
      `Strong (${JOB_FIT_BANDS.strong}+)`,
      "Tailored (or Light)",
      "Review resumes before applying",
    ],
  },
];

interface WorkflowPresetPatch {
  applicationDefaults: UpdateApplicationDefaultsInput;
  workspaceBehavior?: UpdateWorkspaceBehaviorInput;
  aiBehavior: UpdateAiBehaviorInput;
  dailyRun: UpdateDailyRunInput;
  /** The resolved resume approach, or undefined when preserving the user's current choice. */
  resumeApproach: ResumeApproach | undefined;
}

/**
 * Computes the ordinary editable Settings values for a dual-persona preset.
 * ADR 0079 compliant: presets only write standard Settings fields — zero mode
 * locks, zero hidden caps, zero withheld tools.
 */
export function resolveWorkflowPresetPatch(
  presetId: WorkflowPresetId,
  options: {
    surface: WorkflowPresetSurface;
    currentResumeApproach?: ResumeApproach | null;
  },
): WorkflowPresetPatch {
  const current = options.currentResumeApproach ?? null;
  if (presetId === "apply_at_scale") {
    // In Settings, always preserve the person's existing tailoring choice
    // (never overwrite it even before async profile-goals load completes).
    // In Onboarding, use Tailored (balanced) because Aggressive is strictly
    // opt-in and requires personal approval of each exact draft before sending.
    const resumeApproach: ResumeApproach | undefined =
      options.surface === "settings" ? undefined : "balanced";
    return {
      applicationDefaults: {
        applicationAutomationMode: "autonomous_submit",
      },
      aiBehavior: {
        aiBehavior: {
          jobSearch: {
            selectivity: "balanced",
          },
        },
        ...(resumeApproach ? { resumeApproach } : {}),
      },
      dailyRun: {
        enabled: true,
        minFit: JOB_FIT_BANDS.good,
      },
      resumeApproach,
    };
  }

  // Curated high-craft: keep Light ("conservative") if already selected,
  // otherwise use Tailored ("balanced").
  const resumeApproach: ResumeApproach =
    current === "conservative" ? "conservative" : "balanced";
  return {
    applicationDefaults: {
      applicationAutomationMode: "confirm_before_submit",
    },
    workspaceBehavior: {
      writeResumesOnShortlist: true,
    },
    aiBehavior: {
      aiBehavior: {
        jobSearch: {
          selectivity: "best_matches",
        },
      },
      resumeApproach,
    },
    dailyRun: {
      enabled: false,
      minFit: JOB_FIT_BANDS.strong,
    },
    resumeApproach,
  };
}

/**
 * Derives whether current editable Settings match one of the two starting
 * presets. Changing any individual setting immediately clears the match so the
 * preset never acts as a lock.
 */
export function detectActiveWorkflowPreset(input: {
  settings: JobFinderSettings | null;
  dailyRun: DailyRunState | null;
  currentResumeApproach?: ResumeApproach | null;
}): WorkflowPresetId | null {
  const { settings, dailyRun, currentResumeApproach } = input;
  if (!settings || !dailyRun) return null;
  const mode = settings.applicationAutomationMode ?? "confirm_before_submit";
  const selectivity = AiBehaviorPreferenceSchema.parse(
    settings.aiBehavior ?? {},
  ).jobSearch.selectivity;
  const writeOnShortlist = writesResumesOnShortlist(settings);
  const effectiveMinFit = resolveDailyRunMinFit(
    dailyRun.schedule.minFit,
    selectivity,
  );

  if (
    mode === "autonomous_submit" &&
    selectivity === "balanced" &&
    dailyRun.schedule.enabled &&
    effectiveMinFit === JOB_FIT_BANDS.good
  ) {
    return "apply_at_scale";
  }

  const curatedApproachMatch =
    currentResumeApproach === "balanced" ||
    currentResumeApproach === "conservative";

  if (
    mode === "confirm_before_submit" &&
    selectivity === "best_matches" &&
    writeOnShortlist &&
    curatedApproachMatch &&
    !dailyRun.schedule.enabled &&
    effectiveMinFit === JOB_FIT_BANDS.strong
  ) {
    return "curated_high_craft";
  }

  return null;
}

/** Resolves the current ResumeApproach from saved settings + goals. */
export function resolveCurrentResumeApproach(
  settings: JobFinderSettings | null,
  tailoringMode?: "conservative" | "balanced" | "aggressive" | null,
): ResumeApproach | null {
  if (!settings && !tailoringMode) return null;
  if (settings?.resumeApplicationMode === "original_resume") {
    return "original_resume";
  }
  if (tailoringMode) return tailoringMode;
  return null;
}
