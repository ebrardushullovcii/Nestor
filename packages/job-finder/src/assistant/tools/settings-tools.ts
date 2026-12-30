import type { AssistantPersonalState } from "../store-reads";
import type { AssistantMessagePart } from "@nestor/contracts";
import {
  AiBehaviorPreferenceSchema,
  ApplicationAttestationKindSchema,
  ApplicationApplyModeSchema,
  ApplicationSalaryDisclosureRuleSchema,
  CoverLetterPolicySchema,
  EligibilityConflictBehaviorSchema,
  ProfileAssistantInitiativeSchema,
  ProfileAssistantReplyStyleSchema,
  UpdateAiBehaviorInputSchema,
  UpdateApplicationDefaultsInputSchema,
  UpdateWorkspaceBehaviorInputSchema,
  MEMORY_PER_PAGE_MB,
  SPEED_LEVELS,
  SPEED_LIMIT_BOUNDS,
  hasCustomSpeedLimits,
  resolveSpeedLimits,
  speedLevelValues,
  collapsesSideMenuWithAssistant,
  showsInMenuBar,
  writesResumesOnShortlist,
  WrittenAnswerLengthSchema,
} from "@nestor/contracts";
import { z } from "zod";
import { defaultResumeLevelLabel } from "../prompt";
import { diffValues } from "../../shared/change-diff";
import type { AssistantToolContext } from "../tool-kit";
import { argText, AssistantToolError, defineTool, json } from "../tool-kit";
import { readAssistantWorkState } from "../work-state";

const describeLevel = (level: keyof typeof SPEED_LEVELS) => {
  const limits = SPEED_LEVELS[level];
  return `${limits.searchPages} search pages, ${limits.applyAtOnce} applications at once, ${limits.waitingPages} waiting pages kept open`;
};

const SETTINGS_LABELS: Record<string, string> = {
  applicationAutomationMode: "Apply mode",
  salaryDisclosure: "Pay questions",
  convertSalaryCurrency: "Convert salary currency",
  resumeTemplateId: "Resume template",
  fontPreset: "Font",
  resumeApplicationMode: "Resume level",
  coverLetter: "Cover letters",
  aiBehavior: "AI behavior",
  collapseSideMenuWithAssistant:
    "Collapse the side menu while the assistant is open",
  writeResumesOnShortlist: "Write resumes when I shortlist",
  showInMenuBar: "Show Nestor in the menu bar",
  showInDock: "Show Nestor in the Dock",
  speedLevel: "Speed",
  speedLimits: "Custom speed limits",
  "speedLimits.searchPages": "Search pages at once",
  "speedLimits.applyAtOnce": "Applications at once",
  "speedLimits.waitingPages": "Waiting tabs kept open",
  tailoringMode: "Resume level",
  searchSelectivity: "Search selectivity",
};

/**
 * Settings writes go through the same narrow methods Settings uses, and the
 * before/after difference becomes the undo receipt.
 */
async function recordSettingsChange(
  context: AssistantToolContext,
  before: AssistantPersonalState,
  after: AssistantPersonalState,
  summary: string,
): Promise<{ parts: AssistantMessagePart[]; receiptId: string | null }> {
  const labelFor = (path: readonly string[]) =>
    SETTINGS_LABELS[path.join(".")] ?? SETTINGS_LABELS[path[0] ?? ""] ?? null;
  const entries = [
    ...diffValues(before.settings, after.settings, { labelFor }).map(
      (entry) => ({
        ...entry,
        path: ["settings", ...entry.path],
      }),
    ),
    ...diffValues(
      {
        tailoringMode: before.searchPreferences.tailoringMode,
        searchSelectivity: before.searchPreferences.searchSelectivity,
      },
      {
        tailoringMode: after.searchPreferences.tailoringMode,
        searchSelectivity: after.searchPreferences.searchSelectivity,
      },
      { labelFor },
    )
      .filter((entry) =>
        ["tailoringMode", "searchSelectivity"].includes(entry.path[0] ?? ""),
      )
      .map((entry) => ({
        ...entry,
        path: ["search_preferences", ...entry.path],
      })),
  ];
  if (entries.length === 0) return { parts: [], receiptId: null };
  const recorded = await context.session.recordChange({
    target: "settings",
    targetId: null,
    summary,
    entries,
  });
  return { parts: [recorded.part], receiptId: recorded.receipt.id };
}

export const readSettingsTool = defineTool({
  name: "read_settings",
  group: "settings",
  description:
    "Reads Settings: writeResumesOnShortlist, apply mode, salaryDisclosure, convertSalaryCurrency, template/font, cover letters, AI behavior, and resume templates (default resume level is in Settings > Resumes).",
  parameters: json.object({}),
  input: z.object({}).passthrough(),
  label: () => "Reading your settings",
  effect: "read",
  async execute(_input, { ports }) {
    const snapshot = await ports.readPersonalState();
    return {
      summary: `Apply mode ${snapshot.settings.applicationAutomationMode ?? "confirm_before_submit"}. Settings > Resumes resume level: ${defaultResumeLevelLabel(snapshot)}.`,
      data: {
        applyMode:
          snapshot.settings.applicationAutomationMode ??
          "confirm_before_submit",
        salaryDisclosure:
          snapshot.settings.salaryDisclosure ?? "pause_for_user",
        convertSalaryCurrency:
          snapshot.settings.convertSalaryCurrency !== false,
        resumeLevel: defaultResumeLevelLabel(snapshot),
        resumeTemplateId: snapshot.settings.resumeTemplateId,
        fontPreset: snapshot.settings.fontPreset,
        coverLetter: snapshot.settings.coverLetter,
        aiBehavior: AiBehaviorPreferenceSchema.parse(
          snapshot.settings.aiBehavior ?? {},
        ),
        collapseSideMenuWithAssistant: collapsesSideMenuWithAssistant(
          snapshot.settings,
        ),
        writeResumesOnShortlist: writesResumesOnShortlist(snapshot.settings),
        showInMenuBar: showsInMenuBar(snapshot.settings),
        showInDock: snapshot.settings.showInDock !== false,
        speed: {
          ...resolveSpeedLimits(snapshot.settings),
          ...(hasCustomSpeedLimits(snapshot.settings)
            ? { customLimits: snapshot.settings.speedLimits }
            : {}),
        },
        activityPaused: snapshot.activityControl.paused ?? false,
        templates: snapshot.availableResumeTemplates.map((template) => ({
          id: template.id,
          label: template.label,
          density: template.density,
        })),
      },
    };
  },
});

export const updateApplySettingsTool = defineTool({
  name: "update_apply_settings",
  group: "settings",
  description:
    "Changes default applying settings: apply mode (confirm_before_submit or autonomous_submit), salaryDisclosure (answer_from_profile or pause_for_user), convertSalaryCurrency (boolean, default true), template, font, coverLetter, or resumeApplicationMode (original_resume or tailored_per_job). Saved with Undo. Defaults only—use send_application to send specific jobs.",
  parameters: json.object({
    applicationAutomationMode: json.enumOf(ApplicationApplyModeSchema.options),
    salaryDisclosure: json.enumOf(
      ApplicationSalaryDisclosureRuleSchema.options,
      "answer_from_profile uses saved pay facts; pause_for_user pauses for required pay.",
    ),
    convertSalaryCurrency: json.boolean(
      "True (default) converts saved pay to employer currency; false pauses when currencies differ.",
    ),
    resumeTemplateId: json.string(),
    fontPreset: json.string(),
    resumeApplicationMode: json.enumOf(["tailored_per_job", "original_resume"]),
    coverLetter: json.looseObject(),
  }),
  input: UpdateApplicationDefaultsInputSchema,
  label: () => "Changing your applying settings",
  effect: "local_write",
  async execute(input, context) {
    const before = await context.ports.readPersonalState();
    context.session.assertCurrent();
    await context.service.updateApplicationDefaults(input);
    const after = await context.ports.readPersonalState();
    const recorded = await recordSettingsChange(
      context,
      before,
      after,
      "Changed applying settings",
    );
    context.ports.publishWorkspaceUpdate();
    return {
      summary: recorded.receiptId
        ? "Saved the applying settings."
        : "Nothing changed.",
      data: { receiptId: recorded.receiptId, savedSettings: after.settings },
      parts: recorded.parts,
    };
  },
});

export const updateAiBehaviorTool = defineTool({
  name: "update_ai_behavior",
  group: "settings",
  description:
    "Changes Settings › AI behavior and Applying writing: how much the assistant volunteers and how long it talks (aiBehavior.profileAssistant), Count remote jobs as any location (aiBehavior.jobSearch.remoteCountsAsAnyLocation: true or false), how applications are written (aiBehavior.applying), cover letters, and the resume approach (original_resume, conservative, balanced, aggressive). How picky a search is is not a setting; it is chosen on Find jobs before each search. Browser permission changes (aiBehavior.browserPermissions: signIn, googleSignIn, solveCaptchas, createAccounts) and enabling expanded representation (aiBehavior.applying.representMe) require the person's explicit request; never turn them on merely to finish another task. Passwords stay in the vault, including generated new-account logins. Browser agents can retrieve emailed verification codes; non-email MFA or a step still failing after a real attempt may need the person on the open website. Send only the fields to change; omitted fields and declaration approvals stay saved.",
  parameters: json.object({
    aiBehavior: json.object({
      profileAssistant: json.object({
        initiative: json.enumOf(ProfileAssistantInitiativeSchema.options),
        replyStyle: json.enumOf(ProfileAssistantReplyStyleSchema.options),
      }),
      jobSearch: json.object({
        remoteCountsAsAnyLocation: json.boolean(
          "Location preference only. True lets reachable remote jobs match any saved place. False requires a saved place match. Neither changes hiring or residence requirements.",
        ),
      }),
      browserPermissions: json.object({
        signIn: json.boolean(
          "Use an existing session or protected saved login when explicitly enabled.",
        ),
        googleSignIn: json.boolean(
          "Use an existing Google session for sign-in or sign-up when explicitly enabled.",
        ),
        solveCaptchas: json.boolean(
          "Attempt browser security checks when explicitly enabled.",
        ),
        createAccounts: json.boolean(
          "Create a required site account when explicitly enabled; missing consent remains with the person.",
        ),
      }),
      applying: json.object({
        representMe: json.boolean(
          'Explicit affirmative opt-in authorizing Nestor to act as the person\'s representative even on "own words / no generic AI" prompts, alongside routine form filling and enabled agreements. Default false (routine filling and enabled declarations remain active when false). Never permits falsely certifying "I did not use AI".',
        ),
        workHistoryComplete: json.boolean(
          'Settings › Applying: "My CV history is complete — answer No for unlisted employers". True tells Apply the original resume and Profile list every employer the person has worked for, so it answers No for an employer absent there instead of asking. Change only when the person asks.',
        ),
        eligibilityConflictBehavior: json.enumOf(
          EligibilityConflictBehaviorSchema.options,
          "What Apply does on explicitly selected jobs with a hard residence, work-permit, or required-language conflict when the form accepts accurate answers: ask_once (confirm once per job), always_apply (apply with real details), or skip. Does not change Daily run selection.",
        ),
        coverLetterPolicy: json.enumOf(CoverLetterPolicySchema.options),
        writtenAnswerLength: json.enumOf(WrittenAnswerLengthSchema.options),
        preApprovedDeclarations: json.array(
          json.enumOf(ApplicationAttestationKindSchema.options),
        ),
        maxApplicationsPerEmployerPerWeek: {
          type: ["integer", "null"],
          minimum: 1,
          maximum: 100,
          description:
            "Optional max applications per employer in a rolling 7-day window (1-100), or null for unlimited.",
        },
      }),
    }),
    coverLetter: json.looseObject(),
    resumeApproach: json.enumOf([
      "original_resume",
      "conservative",
      "balanced",
      "aggressive",
    ]),
  }),
  input: UpdateAiBehaviorInputSchema,
  label: () => "Changing AI behavior settings",
  effect: "local_write",
  async execute(input, context) {
    const before = await context.ports.readPersonalState();
    context.session.assertCurrent();
    await context.service.updateAiBehavior(input);
    const after = await context.ports.readPersonalState();
    const recorded = await recordSettingsChange(
      context,
      before,
      after,
      "Changed AI behavior",
    );
    context.ports.publishWorkspaceUpdate();
    return {
      summary: recorded.receiptId ? "Saved AI behavior." : "Nothing changed.",
      data: {
        receiptId: recorded.receiptId,
        aiBehavior: AiBehaviorPreferenceSchema.parse(
          after.settings.aiBehavior ?? {},
        ),
        resumeApplicationMode: after.settings.resumeApplicationMode,
        resumeApproach:
          after.settings.resumeApplicationMode === "original_resume"
            ? "original_resume"
            : after.searchPreferences.tailoringMode,
      },
      parts: recorded.parts,
    };
  },
});

export const updateWorkspaceBehaviorTool = defineTool({
  name: "update_workspace_behavior",
  group: "settings",
  description:
    "Changes whether the left side menu folds to icons while this assistant sidebar is open (Settings > App & device), whether a resume starts writing as soon as a job is shortlisted (Settings > AI behavior > Resumes), the Mac menu bar and Dock icons (Settings > App & device), and Speed (Settings > App & device): how many pages and applications Job Finder runs at once. Send only the fields to change.",
  parameters: json.object({
    collapseSideMenuWithAssistant: json.boolean(
      "On (the default) folds the side menu while the assistant is open.",
    ),
    writeResumesOnShortlist: json.boolean(
      "On (the default) starts writing a job's resume at its level as soon as it is shortlisted. Off leaves resumes for the person to create.",
    ),
    showInMenuBar: json.boolean(
      "Mac only. On by default. The menu bar and Dock icons are independent. Closing the window keeps Nestor running.",
    ),
    showInDock: json.boolean(
      "Mac only. On by default. Also controls Command-Tab. With both icons off, Option+Shift+Command+N reopens Nestor. If that shortcut is unavailable, the Dock icon stays.",
    ),
    speedLevel: json.enumOf(
      [...speedLevelValues],
      `standard (the default: ${describeLevel("standard")}), faster (${describeLevel("faster")}) or maximum (${describeLevel("maximum")}). Picking a preset clears any custom counts unless speedLimits is also supplied. Faster levels use more memory and spend AI limits sooner; change it only when the person asks.`,
    ),
    speedLimits: {
      type: ["object", "null"],
      description: `Optional exact concurrency counts overriding the active preset (send null to reset all custom counts back to the preset; send null for a field to reset just that count). Ranges: searchPages (${SPEED_LIMIT_BOUNDS.searchPages.min}-${SPEED_LIMIT_BOUNDS.searchPages.max}), applyAtOnce (${SPEED_LIMIT_BOUNDS.applyAtOnce.min}-${SPEED_LIMIT_BOUNDS.applyAtOnce.max}), waitingPages (${SPEED_LIMIT_BOUNDS.waitingPages.min}-${SPEED_LIMIT_BOUNDS.waitingPages.max}, 0 closes finished forms after saving them). Active search and apply tabs share the 16-tab browser ceiling and same-site serialization still applies; higher counts use more memory (~${MEMORY_PER_PAGE_MB} MB per open page) and spend AI limits faster. Changes take effect immediately: raising starts queued work, lowering lets running work finish first, and lowering waitingPages closes the oldest saved forms.`,
      properties: {
        searchPages: {
          type: ["integer", "null"],
          minimum: SPEED_LIMIT_BOUNDS.searchPages.min,
          maximum: SPEED_LIMIT_BOUNDS.searchPages.max,
          description: `Concurrent browser search pages (${SPEED_LIMIT_BOUNDS.searchPages.min}-${SPEED_LIMIT_BOUNDS.searchPages.max}), or null for the preset default.`,
        },
        applyAtOnce: {
          type: ["integer", "null"],
          minimum: SPEED_LIMIT_BOUNDS.applyAtOnce.min,
          maximum: SPEED_LIMIT_BOUNDS.applyAtOnce.max,
          description: `Concurrent applications (${SPEED_LIMIT_BOUNDS.applyAtOnce.min}-${SPEED_LIMIT_BOUNDS.applyAtOnce.max}), or null for the preset default.`,
        },
        waitingPages: {
          type: ["integer", "null"],
          minimum: SPEED_LIMIT_BOUNDS.waitingPages.min,
          maximum: SPEED_LIMIT_BOUNDS.waitingPages.max,
          description: `Waiting application tabs kept open (${SPEED_LIMIT_BOUNDS.waitingPages.min}-${SPEED_LIMIT_BOUNDS.waitingPages.max}), or null for the preset default.`,
        },
      },
      additionalProperties: false,
    },
  }),
  input: UpdateWorkspaceBehaviorInputSchema,
  label: () => "Changing workspace settings",
  effect: "local_write",
  async execute(input, context) {
    const before = await context.ports.readPersonalState();
    context.session.assertCurrent();
    await context.service.updateWorkspaceBehavior(input);
    const after = await context.ports.readPersonalState();
    const resolvedSpeed = resolveSpeedLimits(after.settings);
    const recorded = await recordSettingsChange(
      context,
      before,
      after,
      `Changed ${
        Object.entries(input)
          .filter(([, value]) => value !== undefined)
          .map(([key, value]) =>
            typeof value === "boolean"
              ? `${SETTINGS_LABELS[key] ?? key}: ${value ? "on" : "off"}`
              : key === "speedLevel"
                ? `Speed: ${SPEED_LEVELS[value as keyof typeof SPEED_LEVELS].label}`
                : key === "speedLimits"
                  ? resolvedSpeed.custom
                    ? `Speed: Custom (${resolvedSpeed.searchPages} search pages, ${resolvedSpeed.applyAtOnce} applications, ${resolvedSpeed.waitingPages} waiting tabs)`
                    : `Speed: ${SPEED_LEVELS[resolvedSpeed.level].label}`
                  : (SETTINGS_LABELS[key] ?? key),
          )
          .join(", ") || "workspace settings"
      }`,
    );
    context.ports.publishWorkspaceUpdate();
    return {
      summary: "Saved.",
      data: { receiptId: recorded.receiptId, speed: resolvedSpeed },
      parts: recorded.parts,
    };
  },
});

export const setAppearanceTool = defineTool({
  name: "set_appearance",
  group: "settings",
  description:
    "Sets the app's appearance, as Settings > App & device does: light, dark, or follow the system.",
  parameters: json.object({ theme: json.enumOf(["light", "dark", "system"]) }, [
    "theme",
  ]),
  input: z.object({ theme: z.enum(["light", "dark", "system"]) }),
  label: (input) => `Switching to ${argText(input.theme)} appearance`,
  effect: "local_write",
  async execute(input, context) {
    const before = await context.ports.readPersonalState();
    context.session.assertCurrent();
    await context.service.updateAppearanceTheme(input.theme);
    const after = await context.ports.readPersonalState();
    const recorded = await recordSettingsChange(
      context,
      before,
      after,
      `Changed appearance to ${input.theme}`,
    );
    context.ports.publishWorkspaceUpdate();
    return {
      canFinish: true,
      summary: `Appearance is now ${after.settings.appearanceTheme}.`,
      data: { receiptId: recorded.receiptId },
      parts: recorded.parts,
    };
  },
});

export const pauseActivityTool = defineTool({
  name: "pause_activity",
  group: "settings",
  description:
    "Pauses or resumes all background Job Finder work (searches, applications, resume queues). finishCurrent lets running work finish first. The pause is the person's brake: resume only when they ask to resume, or when they answer yes after you asked, never just because another request needs it.",
  parameters: json.object(
    {
      paused: json.boolean(),
      finishCurrent: json.boolean(),
      reason: json.string(),
    },
    ["paused"],
  ),
  input: z.object({
    paused: z.boolean(),
    finishCurrent: z.boolean().default(false),
    reason: z.string().trim().optional(),
  }),
  label: (input) =>
    input.paused ? "Pausing Job Finder" : "Resuming Job Finder",
  effect: "local_write",
  async execute(input, { service, session, ports }) {
    session.assertCurrent();
    await service.setActivityControl({
      paused: input.paused,
      reason: input.reason ?? null,
      ...(input.finishCurrent
        ? { pauseBehavior: "finish_current" as const }
        : {}),
    });
    const after = await ports.readPersonalState();
    const work = readAssistantWorkState(ports, after);
    // Applications already filling or sending finish; pausing stops the next.
    const finishing = input.paused
      ? (
          await Promise.all(
            (["running", "submitting"] as const).map((state) =>
              ports.readCommand("list_application_work", { state, limit: 1 }),
            ),
          )
        ).some((page) => page.rows.length > 0)
      : false;
    ports.publishWorkspaceUpdate();
    return {
      summary: input.paused
        ? `Background work is paused.${work.resumeImport.active ? " Resume import is still running; it was not stopped." : ""}${finishing ? " Current applications are still finishing." : ""}`
        : "Resumed.",
      data: {
        activityPaused: after.activityControl.paused,

        resumeImport: work.resumeImport,
      },
    };
  },
});

export const setDefaultResumeLevelTool = defineTool({
  name: "set_default_resume_level",
  group: "settings",
  description:
    "Sets Settings > Resumes > Resume level for newly shortlisted jobs: Original, Light, Tailored, Aggressive. Existing jobs keep their levels. Use for default requests; set_resume_level changes only named jobs.",
  parameters: json.object(
    { level: json.enumOf(["original", "light", "tailored", "aggressive"]) },
    ["level"],
  ),
  input: z.object({
    level: z.enum(["original", "light", "tailored", "aggressive"]),
  }),
  label: () => "Changing the default resume approach",
  effect: "local_write",
  async execute(input, context) {
    const approach = {
      original: "original_resume",
      light: "conservative",
      tailored: "balanced",
      aggressive: "aggressive",
    } as const;
    const result = await updateAiBehaviorTool.execute(
      { resumeApproach: approach[input.level] },
      context,
    );
    const saved = await context.ports.readPersonalState();
    const actual =
      saved.settings.resumeApplicationMode === "original_resume"
        ? "original"
        : saved.searchPreferences.tailoringMode === "conservative"
          ? "light"
          : saved.searchPreferences.tailoringMode === "aggressive"
            ? "aggressive"
            : "tailored";
    if (actual !== input.level)
      throw new AssistantToolError(
        "conflict",
        "The saved default does not match the requested resume approach. Read Settings before reporting success.",
      );
    return {
      ...result,
      summary: `The saved default resume level in Settings > Resumes is ${actual[0]!.toUpperCase()}${actual.slice(1)}. Existing job choices are preserved.`,
      data: {
        ...(result.data as Record<string, unknown>),
        defaultResumeLevel: actual,
      },
    };
  },
});

export const settingsTools = [
  setDefaultResumeLevelTool,
  setAppearanceTool,
  readSettingsTool,
  updateApplySettingsTool,
  updateAiBehaviorTool,
  updateWorkspaceBehaviorTool,
  pauseActivityTool,
];
