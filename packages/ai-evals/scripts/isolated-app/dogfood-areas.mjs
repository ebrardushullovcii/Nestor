// Single source of truth for Nestor `pnpm dogfood` canonical areas.
// Both `--full` and targeted `--area <a[,b]>` runs compose through this
// declarative registry so targeted runs and full pre-install runs execute the
// exact same invariants, visual evidence captures, and clip routines with zero drift.

export const VISUAL_CRAFT_RUBRIC = Object.freeze([
  {
    id: "color_restraint",
    ruleIds: ["C1", "C2", "C3", "C4", "X1", "X2"],
    title: "Color restraint & semantic calm",
    criteria:
      "[C1–C4, X1–X2] Amber/red/warning tints are reserved strictly for compact badges and count pills (no yellow-on-yellow full-width banners C1–C2, max 1 calm status bar per region C3, max 1 filled primary CTA per pane C4); readable WCAG AA foreground/background contrast in both light and dark modes (X1); no rainbow status clutter.",
  },
  {
    id: "toolbar_hierarchy",
    ruleIds: ["K1", "K2", "K3", "K4", "C4", "D1", "D2", "D3"],
    title: "Toolbar hierarchy & control parity",
    criteria:
      "[K1–K4, C4, D1–D3] Clear primary vs. secondary hierarchy with <= 2 toolbar rows at 1280px (C4); named height tiers only (K1), aligned heights and center-Y <= 2px across all side-by-side interactive rowmates (K2), >= 24x24px clickable targets (K3), equal-height ChoiceCards (K4); zero double-truncation on detail headers (D1) and unclipped buttons/summaries at 1050px, 1280px, and 1440px (D2–D3).",
  },
  {
    id: "density_whitespace",
    ruleIds: ["S1", "S2", "S3", "S4", "S5", "S6", "T1", "T2", "T3", "T4", "D2", "D4"],
    title: "Density, whitespace & layout balance",
    criteria:
      "[S1–S6, T1–T4, D2, D4] 4px spacing rhythm (S1–S2), >= 8px target / >= 4px floor divider clearance on both sides (S3), popover/sticky/card clearances (S4–S6), strict 7-step type scale >= 12px with no dynamic per-item font shrinking (T1–T4); tight row packing without collapse (D2); no phantom trailing scroll voids; primary task canvas dominates the viewport (Shortlisted paper >= 55% vh, D4).",
  },
  {
    id: "copy_honesty",
    ruleIds: ["D3", "T1", "T2"],
    title: "Copy honesty & zero developer leaks",
    criteria:
      "[D3, T1–T2] All visible labels, badges, counts, and status lines read like polished human product copy — zero raw snake_case enum tokens, internal field keys, `.env.local` paths, stack traces, or broken singular/plural grammar; tooltips on truncated copy (D3).",
  },
  {
    id: "dark_mode_parity",
    ruleIds: ["X1", "X2", "C1", "C2"],
    title: "Dark-mode parity",
    criteria:
      "[X1–X2, C1–C2] Every primary screen, sub-tab, popover, dropdown, and embedded surface adapts cleanly in dark theme with crisp surfaces, borders, readable text, and zero blinding light-mode patches or amber-on-amber glare.",
  },
  {
    id: "motion_continuity",
    ruleIds: ["D2", "D4"],
    title: "Motion continuity & live responsiveness",
    criteria:
      "[D2, D4] Continuous 30fps scrolling, detail/resume switches, and pagination feel immediate and fluid under active Search/Fit load — zero blank-frame remount flashes, layout bounce, frozen frames, or focus/dropdown theft.",
  },
  {
    id: "state_and_copy_coherence",
    ruleIds: ["D3", "T2", "C3"],
    title: "State & copy coherence",
    criteria:
      "[D3, T2, C3] Counts, badges, primary button states, and status lines agree algebraically across every screen (Header Needs you badge === Workbench count === SQLite; Home 'Apply is working' has zero ghost counts; Home 'Apply to N approved jobs' matches Shortlisted › Approved bulk eligibility; Applications Ready matches Home waiting Ready; archived jobs never leak into Needs you; Settings › App & device never claims Connected/In use for an offline or orphaned browser) — cross-check screenshots against `screen-truth-summary.json`.",
  },
]);

/**
 * 13 canonical dogfood areas covering the entire Nestor desktop application.
 * `POPULATED_AREA_IDS` (12 areas) execute inside the main populated Electron
 * session; `onboarding` runs against an isolated `fresh-start` empty DB.
 */
export const DOGFOOD_AREAS = Object.freeze([
  {
    id: "shell",
    title: "App Shell, Overlays & Companion",
    description:
      "Topbar, collapsed/expanded sidebar rail, ⌘K search modal, Activity drawer, BrowserPeek embedded browser, Shortcuts dialog, Chrome Companion sync & stale alert, focus-theft, memory/process ceiling, clean restart.",
    defaultPreset: "quick",
    populated: true,
    screens: ["Home", "Find jobs", "Settings"],
    smoothnessScreens: ["Find jobs", "Shortlisted"],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_a_memory_and_process_ceiling",
      "gate_a_no_focus_theft",
      "gate_a_cls_and_header_stability",
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_text_contrast",
      "gate_d_smoothness_clip",
      "gate_f_companion_sync_and_staleness",
      "gate_f_restart_persistence",
    ],
  },
  {
    id: "home",
    title: "Home Overview",
    description:
      "Overview cards, charts, reply-check banner, Needs you jump links, scroll-void return from Settings.",
    defaultPreset: "scale",
    populated: true,
    screens: ["Home", "Settings"],
    smoothnessScreens: ["Home", "Find jobs"],
    invariants: [
      "gate_a_workload_overlap",
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_a_cls_and_header_stability",
      "gate_b_19_schedule_and_seams",
      "gate_c_no_raw_dev_text",
      "gate_c_count_agreement_and_banners",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_scroll_void",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_w_human_workflows",
    ],
  },
  {
    id: "find-jobs",
    title: "Find Jobs",
    description:
      "List & detail, filter/sort, active Search/Fit load, Daily run progress & Stop, Continue reading, header-mask occlusion, scrolled list.",
    defaultPreset: "scale",
    supportedPresets: ["scale", "daily-run", "quick"],
    populated: true,
    screens: ["Find jobs"],
    smoothnessScreens: ["Find jobs"],
    invariants: [
      "gate_a_workload_overlap",
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_a_daily_run_honest_progress",
      "gate_a_no_focus_theft",
      "gate_a_cls_and_header_stability",
      "gate_b_19_schedule_and_seams",
      "gate_b_transition_stability",
      "gate_c_no_raw_dev_text",
      "gate_c_count_agreement_and_banners",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_list_paint_and_packing",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_primary_title_truncation",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_w_human_workflows",
    ],
  },
  {
    id: "shortlisted",
    title: "Shortlisted & Resume Review",
    description:
      "To review/Approved, status <select> under active load, Resume/Edit/Changes/Cover letter, worst-case banner stack & >=55% paper height, click-paper-to-edit, Changes persistence, per-item Keep/Revise, job-switch atomic transition & smoothness, narrow 1050x760, dark mode.",
    defaultPreset: "scale",
    populated: true,
    screens: ["Shortlisted"],
    smoothnessScreens: ["Shortlisted"],
    invariants: [
      "gate_a_workload_overlap",
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_a_dropdown_stability",
      "gate_b_07_shortlisted_click_to_edit",
      "gate_b_09_shortlisted_changes_persistence",
      "gate_b_transition_stability",
      "gate_c_10_shortlisted_paper_height",
      "gate_c_no_raw_dev_text",
      "gate_c_count_agreement_and_banners",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_list_paint_and_packing",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_primary_title_truncation",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_e_resume_copy_audit",
      "gate_w_human_workflows",
    ],
  },
  {
    id: "needs-you",
    title: "Needs You Workbench",
    description:
      "Workbench, By application, All items, Saved answers, uppercase NO boolean choice, Uncertain sends (Show list, clickable application link, per-row Check with AI), Skip grammar & Undo.",
    defaultPreset: "needs-you-storm",
    populated: true,
    screens: ["Needs you", "Settings"],
    smoothnessScreens: ["Needs you"],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_b_03_needs_you_uppercase_choice",
      "gate_b_04_05_uncertain_sends_order_and_isolation",
      "gate_b_08_needs_you_skip_grammar",
      "gate_c_no_raw_dev_text",
      "gate_c_count_agreement_and_banners",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_list_paint_and_packing",
      "gate_c_scroll_void",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_w_human_workflows",
    ],
  },
  {
    id: "applications",
    title: "Applications Tracker",
    description:
      "List & Board views, stage pills, status <select> under active load, Applying row controls, Sent review / Blocked / Unconfirmed, narrow 1050x760, dark mode.",
    defaultPreset: "scale",
    populated: true,
    screens: ["Applications"],
    smoothnessScreens: ["Applications"],
    invariants: [
      "gate_a_workload_overlap",
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_a_dropdown_stability",
      "gate_b_01_applying_controls",
      "gate_b_19_schedule_and_seams",
      "gate_b_applications_unconfirmed_filter",
      "gate_b_application_send_numbering",
      "gate_b_board_drag_to_empty_stage",
      "gate_b_transition_stability",
      "gate_c_11_applications_stage_pills",
      "gate_c_no_raw_dev_text",
      "gate_c_count_agreement_and_banners",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_list_paint_and_packing",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_primary_title_truncation",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_w_human_workflows",
    ],
  },
  {
    id: "schedule",
    title: "Schedule (Interviews, Assignments & Deadlines)",
    description:
      "Top-level Schedule agenda, Past due & Awaiting outcome sections, date-only deadlines, rescheduled badges, mini-month & Needs a date right rail, narrow Calendar toggle, BoardDetailSheet slide-over, Upcoming/Past tabs, type filter, + Add / menu (.ics & Reschedule), Home Coming up View schedule link, dark mode.",
    defaultPreset: "scale",
    populated: true,
    screens: ["Schedule", "Home"],
    smoothnessScreens: ["Schedule"],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_a_cls_and_header_stability",
      "gate_b_transition_stability",
      "gate_b_19_schedule_and_seams",
      "gate_c_no_raw_dev_text",
      "gate_c_count_agreement_and_banners",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_scroll_void",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_w_human_workflows",
    ],
  },
  {
    id: "profile",
    title: "Profile & Candidate Data",
    description:
      "Basics, Work history/Experience, Background, Preferences, Files, Answers, import suggestion Edit this, Background dedup, rowmate height parity.",
    defaultPreset: "quick",
    populated: true,
    screens: ["Profile", "Settings"],
    smoothnessScreens: ["Profile"],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_b_12_profile_suggestions_clean_and_focus",
      "gate_c_16_profile_background_structure",
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_scroll_void",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
    ],
  },
  {
    id: "job-sites",
    title: "Profile › Job Sites",
    description:
      "Profile › Job sites, row layout/paint/packing, continuous virtualized scroll smoothness, detail action buttons (Set up with AI / Sign in yourself unclipped), bulk Check N sites in-flight nav survival, dark mode.",
    defaultPreset: "quick",
    populated: true,
    screens: ["Profile"],
    smoothnessScreens: ["Profile"],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_b_transition_stability",
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_list_paint_and_packing",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_primary_title_truncation",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_f_in_flight_nav_survival",
    ],
  },
  {
    id: "settings",
    title: "Settings",
    description:
      "AI behavior, Resumes, Applying (sticky-nav clearance & ChoiceCards parity), App & device, scroll-spy down & back to top, Settings -> shorter route scroll-void.",
    defaultPreset: "quick",
    populated: true,
    screens: ["Settings", "Home", "Profile", "Needs you"],
    smoothnessScreens: ["Settings"],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_b_18_settings_tab_scroll_spy",
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_scroll_void",
      "gate_c_control_geometry_and_dividers",
      "gate_c_text_contrast",
      "gate_c_surface_calm_and_toolbar_budget",
      "gate_d_smoothness_clip",
      "gate_w_human_workflows",
    ],
  },
  {
    id: "assistant",
    title: "Assistant Sidebar",
    description:
      "Right Assistant sidebar, context chip, Chat history dropdown stacking, CheckedOpenings multi-city pagination stability & unclipped card top, dark mode.",
    defaultPreset: "quick",
    populated: true,
    screens: ["Home"],
    smoothnessScreens: ["Find jobs"],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_b_transition_stability",
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_text_contrast",
      "gate_d_smoothness_clip",
    ],
  },
  {
    id: "live-assistant",
    title: "Live Assistant Shell",
    description:
      "/live-assistant module switch, interviews list, calendar, round prep, every settings section, a live call with its popup window, the after-call review, dark mode, return to Job Finder. (Report issues only; coordinate before editing Vigan's module.)",
    defaultPreset: "scale",
    populated: true,
    screens: ["Live Assistant"],
    smoothnessScreens: ["Live Assistant"],
    note: "Report issues only; coordinate with Vigan before editing Live Assistant source files.",
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_text_contrast",
      "gate_d_smoothness_clip",
      "gate_f_live_assistant_shell",
    ],
  },
  {
    id: "onboarding",
    title: "Day-1 Onboarding (Fresh Start)",
    description:
      "Forced fresh-start empty DB: Day-1 guided setup, unconfigured AI state, empty nav & calm empty Schedule states, dark mode.",
    defaultPreset: "fresh-start",
    forcedPreset: "fresh-start",
    populated: false,
    screens: ["Home", "Find jobs", "Schedule", "Profile", "Settings"],
    smoothnessScreens: [],
    invariants: [
      "gate_a_main_event_loop_stalls",
      "gate_a_interaction_p95",
      "gate_a_window_responding",
      "gate_c_no_raw_dev_text",
      "gate_c_overflow_and_wheel_scroll",
      "gate_c_control_occlusion",
      "gate_c_text_contrast",
    ],
  },
]);

export const DOGFOOD_AREA_MAP = Object.freeze(
  Object.fromEntries(DOGFOOD_AREAS.map((area) => [area.id, area])),
);

export const DOGFOOD_AREA_IDS = Object.freeze(
  DOGFOOD_AREAS.map((area) => area.id),
);

export const POPULATED_AREA_IDS = Object.freeze(
  DOGFOOD_AREAS.filter((area) => area.populated).map((area) => area.id),
);

/**
 * Parses and validates `--area` arguments (accepts string, comma-separated
 * string, or array of strings). Deduplicates while preserving canonical order
 * or input order, and throws a clear error for any unknown area ID.
 */
export function resolveDogfoodAreas(raw) {
  const inputs = Array.isArray(raw) ? raw : raw == null ? [] : [raw];
  const tokens = [];
  for (const item of inputs) {
    for (const part of String(item ?? "").split(",")) {
      const trimmed = part.trim().toLowerCase();
      if (trimmed) tokens.push(trimmed);
    }
  }
  if (tokens.length === 0) {
    throw new Error(
      `--area requires at least one area ID. Valid areas: ${DOGFOOD_AREA_IDS.join(", ")}`,
    );
  }
  const unknown = tokens.filter((id) => !DOGFOOD_AREA_MAP[id]);
  if (unknown.length > 0) {
    throw new Error(
      `Unknown --area value(s): ${unknown.join(", ")}. Valid areas: ${DOGFOOD_AREA_IDS.join(", ")}`,
    );
  }
  return [...new Set(tokens)];
}

/**
 * Selects the default synthetic preset for a list of resolved area IDs.
 * Priority: forced `fresh-start` (only when `onboarding` is the sole area),
 * `needs-you-storm` if `needs-you` is included, `scale` if any area defaults
 * to `scale`, otherwise `quick`.
 */
export function resolveDefaultPresetForAreas(areaIds = []) {
  const ids = areaIds.length > 0 ? areaIds : POPULATED_AREA_IDS;
  if (ids.length === 1 && ids[0] === "onboarding") {
    return "fresh-start";
  }
  const populatedIds = ids.filter((id) => id !== "onboarding");
  if (populatedIds.length === 1) {
    return DOGFOOD_AREA_MAP[populatedIds[0]]?.defaultPreset ?? "scale";
  }
  if (populatedIds.some((id) => DOGFOOD_AREA_MAP[id]?.defaultPreset === "scale")) {
    return "scale";
  }
  if (populatedIds.includes("needs-you")) {
    return "needs-you-storm";
  }
  return "quick";
}

/**
 * Returns the union of invariant IDs in scope for the selected area list.
 */
export function getInScopeInvariantIds(areaIds = []) {
  const out = new Set();
  for (const id of areaIds) {
    const area = DOGFOOD_AREA_MAP[id];
    if (!area) continue;
    for (const inv of area.invariants) {
      out.add(inv);
    }
  }
  return out;
}

/**
 * Formats the 13 canonical areas for `--list-areas`.
 */
export function formatDogfoodAreasList() {
  const lines = [
    "Canonical `pnpm dogfood --area <id[,id...]>` areas (13 total):",
    "",
  ];
  for (const area of DOGFOOD_AREAS) {
    const presetTag = area.forcedPreset
      ? `forced preset: ${area.forcedPreset}`
      : `default preset: ${area.defaultPreset}`;
    lines.push(`  ${area.id.padEnd(16)} [${presetTag}] — ${area.description}`);
  }
  lines.push("");
  lines.push("Examples:");
  lines.push("  pnpm dogfood --area shortlisted");
  lines.push("  pnpm dogfood --area shortlisted,applications --data <real-profile-copy>");
  lines.push("  pnpm dogfood --area find-jobs --preset daily-run");
  lines.push("  pnpm dogfood --area onboarding");
  lines.push("");
  return lines.join("\n");
}

/**
 * Generates a completely blind multi-model Visual & UX Craft Council prompt
 * (`council-brief.md`) referencing ONLY the captured screenshots, clips, PDFs,
 * and objective telemetry — NEVER PR diffs, commit messages, or implementation hints.
 */
export function renderCouncilBriefMarkdown({
  verdict,
  manifest,
  screenshots,
  clips,
  pdfs,
  screenTruthSummary = null,
} = {}) {
  const shotList = screenshots ?? manifest?.screenshots ?? [];
  const clipList = clips ?? manifest?.clips ?? [];
  const pdfList = pdfs ?? manifest?.pdfs ?? [];
  const sha = verdict?.sha ?? manifest?.sha ?? "unknown";
  const scope = verdict?.scope ?? manifest?.scope ?? verdict?.mode ?? "full";
  const areas = verdict?.areas ?? manifest?.areas ?? [];
  const platform = verdict?.platform ?? manifest?.platform ?? "unknown";
  const dataKind = verdict?.dataKind ?? manifest?.dataKind ?? "unknown";
  const preset = verdict?.preset ?? manifest?.preset ?? "real-profile";
  const screenTruthFile =
    manifest?.reports?.screenTruthSummaryJson ??
    verdict?.screenTruthSummary ??
    "screen-truth-summary.json";
  const episodicCoverageFile =
    manifest?.reports?.episodicCoverageJson ??
    verdict?.episodicCoverage ??
    "episodic-coverage.json";
  const maxScore = VISUAL_CRAFT_RUBRIC.length * 5;

  const lines = [
    "# Blind Visual & UX Craft Council Brief",
    "",
    "> **BLIND REVIEW RULE:** You are grading the running desktop application purely from the captured screenshots, 30fps smoothness clip(s), rendered PDFs, `screen-truth-summary.json`, and objective manifest telemetry below. Do **NOT** read git diffs, commit messages, PR descriptions, or implementation source code while forming your verdict. Do **NOT** grade lightly or excuse visual/render defects as minor polish.",
    "",
    "## Run Identity (Cite Exact Commit SHA in Your Verdict)",
    "",
    `- **Commit SHA:** \`${sha}\` (dirty: \`${Boolean(verdict?.dirty)}\`)`,
    `- **Scope:** \`${scope}\` | **Mode:** \`${verdict?.mode ?? scope}\` | **Install Eligible:** \`${Boolean(verdict?.installEligible)}\``,
    `- **Areas Covered (${areas.length}):** ${areas.map((a) => `\`${a}\``).join(", ") || "none"}`,
    `- **Platform:** \`${platform}\` | **Data:** \`${dataKind}\` | **Preset:** \`${preset}\``,
    `- **Automated Gate Verdict:** ${verdict?.passed ? "PASS" : "FAIL"} (${verdict?.summary ? `PASS=${verdict.summary.PASS ?? 0}, FAIL=${verdict.summary.FAIL ?? 0}, UNEXERCISED=${verdict.summary.UNEXERCISED ?? 0}, INCONCLUSIVE=${verdict.summary.INCONCLUSIVE ?? 0}, HARNESS_ERROR=${verdict.summary.HARNESS_ERROR ?? 0}` : "n/a"})`,
    `- **Cross-Screen Truth Summary:** \`${screenTruthFile}\` | **Workflow Coverage:** \`${episodicCoverageFile}\``,
    ...(Array.isArray(manifest?.seedInfo?.clonePromotedShortlisted) &&
    manifest.seedInfo.clonePromotedShortlisted.length > 0
      ? [
          `- **Real-profile clone Shortlisted coverage:** Promoted ${manifest.seedInfo.clonePromotedShortlisted.length} existing real drafted job(s) from this clone's saved history into Shortlisted (strictly inside the disposable clone; source DB untouched) so populated Shortlisted views and switching are exercised with real resumes.`,
        ]
      : []),
    "",
    `## ${VISUAL_CRAFT_RUBRIC.length}-Point Visual & UX Craft Council Rubric (${maxScore} Points Total)`,
    "",
    `Grade **every** captured screen, sub-tab, theme, viewport width, clip, and cross-screen state summary against all ${VISUAL_CRAFT_RUBRIC.length} dimensions (1–5 each, ${maxScore} points total) and cite the canonical \`docs/UI_DESIGN_RULES.md\` Rule IDs (\`T1–T4\` typography, \`K1–K4\` controls, \`S1–S6\` spacing/dividers, \`D1–D4\` anti-truncation, \`C1–C4\` visual calm, \`X1–X2\` cross-module tokens). Any rendering bug or state-truth contradiction (blank strip, clipped control, double-truncated detail title, collapsed row, yellow-on-yellow banner, unreadable low-contrast text, missing paint, frozen motion, raw developer text leak, ghost 'Apply is working' count, badge/count mismatch, or lying Connected browser status) is an automatic **FAIL** that must be root-caused and fixed before install.`,
    "",
  ];

  VISUAL_CRAFT_RUBRIC.forEach((item, index) => {
    const ruleTag = Array.isArray(item.ruleIds) && item.ruleIds.length > 0
      ? ` — rules: ${item.ruleIds.join(", ")}`
      : "";
    lines.push(`${index + 1}. **${item.title}** (\`${item.id}\`${ruleTag}): ${item.criteria}`);
  });

  if (areas.includes("live-assistant")) {
    lines.push("");
    lines.push(
      "> **Module note (`live-assistant`):** Report any Live Assistant defects clearly in your findings, and note that code edits to Live Assistant require coordinating with Vigan first.",
    );
  }

  lines.push("");
  lines.push(`## Cross-Screen State & Truth Telemetry (\`${screenTruthFile}\`)`);
  lines.push("");
  if (screenTruthSummary) {
    lines.push(
      `- **Truth Equations Verdict:** \`${screenTruthSummary.ok ? "PASS" : "FAIL"}\` (checked: ${(screenTruthSummary.checkedEquations ?? []).join(", ") || "none"}; missingObservations: ${(screenTruthSummary.missingObservations ?? []).length}; issues: ${(screenTruthSummary.issues ?? []).length})`,
    );
    if (screenTruthSummary.screens?.header) {
      lines.push(
        `- **Header & Needs you:** headerBadge=${screenTruthSummary.screens.header.needsYouBadge ?? "n/a"}, workbench=${screenTruthSummary.screens.needsYou?.workbenchCount ?? "n/a"}, authoritative=${screenTruthSummary.screens.needsYou?.authoritativeCount ?? "n/a"}`,
      );
    }
    if (screenTruthSummary.screens?.home) {
      lines.push(
        `- **Home & Approved:** applyWorkingDisplayed=${screenTruthSummary.screens.home.applyWorkingDisplayed ?? "n/a"}, readyToApply=${screenTruthSummary.screens.home.readyToApply ?? "n/a"} (shortlistedApprovedBulk=${screenTruthSummary.screens.shortlistedApproved?.bulkReadyCount ?? "n/a"}, sqlBulkReady=${screenTruthSummary.sqlite?.bulkApplyReadyApprovedCount ?? "n/a"})`,
      );
    }
    if (screenTruthSummary.statusRule) {
      const rule = screenTruthSummary.statusRule;
      lines.push(
        `- **One status on every screen:** \`${rule.ok ? "PASS" : "FAIL"}\` over ${rule.applications ?? "n/a"} application(s) (${rule.archived ?? 0} archived); lanes ${JSON.stringify(rule.lanes ?? {})}; compared by id: ${Object.entries(rule.compared ?? {}).map(([screen, n]) => `${screen}=${n}`).join(", ") || "none"}; seed expectations: ${rule.seedExpectations ?? "none (real profile)"}; issues: ${(rule.issues ?? []).length}`,
      );
    }
    if (screenTruthSummary.screens?.settingsExternalBrowser) {
      const ext = screenTruthSummary.screens.settingsExternalBrowser;
      lines.push(
        `- **Settings External Browser:** pill=\`${ext.statusPillText || "none"}\`, pinned=${ext.pinnedBrowserId ?? "null"} (online=${Boolean(ext.pinnedBrowserOnline)}), inUseBadges=${ext.inUseCount ?? 0}, truthIssues=${(ext.truthIssues ?? []).length}`,
      );
    }
    if ((screenTruthSummary.issues ?? []).length > 0) {
      lines.push(
        `- **Detected Truth Violations:** ${screenTruthSummary.issues.map((i) => `\`${i.kind}\``).join(", ")}`,
      );
    }
  } else {
    lines.push(
      `Cross-check captured screenshot badges, counts, primary buttons, and status lines against \`${screenTruthFile}\` for Rubric #7 (\`state_and_copy_coherence\`).`,
    );
  }

  lines.push("");
  lines.push(`## Captured Screenshots (${shotList.length})`);
  lines.push("");
  const restingShots = shotList.filter((s) => s?.phase === "resting_real_state");
  const stressShots = shotList.filter((s) => s?.phase === "post_active_load_stress");
  if (restingShots.length > 0) {
    lines.push(
      `> **Real-profile capture split:** ${restingShots.length} capture(s) tagged \`phase=resting_real_state\` were taken immediately on launch **BEFORE** offline network-blocked Search stress (showing true resting DB state). ${stressShots.length} capture(s) tagged \`phase=post_active_load_stress\` were taken **AFTER** offline active-load probes ran (simulated offline site errors are expected there).`,
    );
    lines.push("");
  }
  const cappedViewportShots = shotList.filter(
    (s) => s?.requestedViewport && s.requestedViewport !== s.viewport,
  );
  if (cappedViewportShots.length > 0) {
    const sample = cappedViewportShots[0];
    lines.push(
      `> **Display viewport note:** The host display capped ${cappedViewportShots.length} wide-window capture(s) (e.g. requested \`${sample.requestedViewport}\` -> actual \`${sample.viewport}\`); filenames and manifest dimensions report the actual rendered size honestly.`,
    );
    lines.push("");
  }
  if (shotList.length === 0) {
    lines.push("_No screenshots were captured in this run._");
  } else {
    lines.push("| Area | Screen | State | Theme | Viewport | File | Context Telemetry |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const s of shotList) {
      const telemetryParts = [];
      if (s.phase) {
        telemetryParts.push(`phase=${s.phase}`);
      }
      if (s.requestedViewport && s.requestedViewport !== s.viewport) {
        telemetryParts.push(`req=${s.requestedViewport}`);
      }
      if (s.visualTelemetry) {
        if (typeof s.visualTelemetry.warningSurfaceCount === "number") {
          telemetryParts.push(`warnings=${s.visualTelemetry.warningSurfaceCount}`);
        }
        if (typeof s.visualTelemetry.chromeHeightPct === "number") {
          telemetryParts.push(`chrome=${s.visualTelemetry.chromeHeightPct}%`);
        }
      }
      if ((s.paintAudit?.blankCount ?? 0) > 0) {
        telemetryParts.push(`BLANK_REGIONS=${s.paintAudit.blankCount}`);
      }
      if (s.scrollVerification) {
        telemetryParts.push(
          `scrollTop=${s.scrollVerification.scrollTop}px(diff=${Boolean(s.scrollVerification.sha256Differs)})`,
        );
      }
      lines.push(
        `| \`${s.area ?? "general"}\` | ${s.screen ?? "?"} | ${s.state ?? "?"} | ${s.theme ?? "light"} | ${s.viewport ?? "?"} | \`${s.relativePath ?? s.absolutePath}\` | ${telemetryParts.join(", ") || "ok"} |`,
      );
    }
  }

  lines.push("");
  lines.push(`## Smoothness Video Clips (${clipList.length})`);
  lines.push("");
  if (clipList.length === 0) {
    lines.push("_No smoothness clip recorded (`--no-video` or `--quick`)._");
  } else {
    for (const clip of clipList) {
      lines.push(`- **${clip.id}**: \`${clip.mp4RelativePath ?? clip.metricsRelativePath}\``);
      if (!clip.metricsRelativePath) {
        // Shows a flow; nothing in it is measured.
        lines.push(`  - ${clip.description}`);
        continue;
      }
      lines.push(
        `  - Metrics: \`${clip.metricsRelativePath}\` | frames=${clip.frames ?? 0}, wall=${clip.wallDurationMs ?? 0}ms, maxGap=${clip.maxGapMs ?? 0}ms (trailing=${clip.trailingGapMs ?? 0}ms${typeof clip.midScrollMaxGapMs === "number" ? `, midScrollMax=${clip.midScrollMaxGapMs}ms` : ""}${typeof clip.transitionMaxGapMs === "number" ? `, transitionMax=${clip.transitionMaxGapMs}ms` : ""}${typeof clip.routeSwitchMaxClickToPaintMs === "number" ? `, routeClickToPaintMax=${clip.routeSwitchMaxClickToPaintMs}ms` : ""}), stutter(>100ms)=${clip.stutterPct ?? 0}%${typeof clip.inputEventsCount === "number" ? `, inputEvents=${clip.inputEventsCount}` : ""}`,
      );
      if (clip.frameTimestampsRelativePath) {
        lines.push(`  - Per-frame timestamps: \`${clip.frameTimestampsRelativePath}\``);
      }
    }
  }

  if (pdfList.length > 0) {
    const freshCount = pdfList.filter((p) => p?.fresh === true).length;
    const histCount = pdfList.length - freshCount;
    lines.push("");
    lines.push(`## Rendered Resume PDFs (${pdfList.length})`);
    lines.push("");
    if (histCount > 0 && freshCount === 0) {
      lines.push(
        `> **Note:** All ${histCount} PDF(s) below are **historical** records already stored in the database before this run (\`fresh: false\`, \`source: "historical_db"\`), not freshly generated by this commit (\`--live-ai\` was not enabled). Report any defects found in them clearly as historical output to verify, separately from this build's UI verdict.`,
      );
      lines.push("");
    }
    for (const pdf of pdfList) {
      const originTag =
        pdf?.fresh === true
          ? "fresh from this run"
          : `historical DB file${pdf?.modifiedAt ? `, modified ${String(pdf.modifiedAt).slice(0, 10)}` : ""}`;
      lines.push(
        `- \`${pdf.fileName ?? pdf.relativePath ?? "resume.pdf"}\` (${pdf.pageCount ?? "?"} page(s), ${originTag})`,
      );
    }
  }

  lines.push("");
  lines.push("## Required Output Format for Each Blind Judge");
  lines.push("");
  lines.push("1. **Verdict:** `PASS` or `FAIL` for commit `" + sha + "`.");
  lines.push(
    `2. **Rubric Scores (1–5, total /${maxScore})** across all ${VISUAL_CRAFT_RUBRIC.length} rubric dimensions (including \`state_and_copy_coherence\` cross-checked against \`${screenTruthFile}\`) with concrete screenshot/clip citations.`,
  );
  lines.push(
    "3. **Blocking Defects:** Every visual, contrast, truncation, clipping, blank-paint, copy, state-coherence, or smoothness defect observed — citing exact screenshot file name / clip timestamp AND the violated `docs/UI_DESIGN_RULES.md` rule ID(s) (`T1–T4`, `K1–K4`, `S1–S6`, `D1–D4`, `C1–C4`, `X1–X2`).",
  );
  lines.push(
    "4. **Unverified / Blind Spots:** Any requested area, sub-tab, or state that looked empty, unexercised, or missing from the evidence pack.",
  );
  lines.push("");
  lines.push(
    "**Scratch files:** Put video frames and crops you extract in one `nestor-review-<your name>` folder inside the system temp folder, and delete it once your verdict is written.",
  );
  lines.push("");

  return lines.join("\n");
}
