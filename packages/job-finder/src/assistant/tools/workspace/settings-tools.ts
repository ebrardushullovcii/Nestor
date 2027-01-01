import {
  AiBehaviorPreferenceSchema,
  ApplicationApplyModeSchema,
  ApplicationSalaryDisclosureRuleSchema,
  UpdateApplicationDefaultsInputSchema,
  hasCustomSpeedLimits,
  resolveSpeedLimits,
  collapsesSideMenuWithAssistant,
  showsInMenuBar,
  writesResumesOnShortlist,
} from "@nestor/contracts";
import { z } from "zod";
import { defaultResumeLevelLabel } from "../../prompt";
import { argText, AssistantToolError, defineTool, json } from "../../turns/tool-kit";
import { readAssistantWorkState } from "../../run-progress/work-state";
import { updateAiBehaviorTool } from "./ai-settings-tool";
import { updateWorkspaceBehaviorTool } from "./workspace-settings-tool";
import { recordSettingsChange } from "./settings-change-receipt";

const readSettingsTool = defineTool({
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

const updateApplySettingsTool = defineTool({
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

const setAppearanceTool = defineTool({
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

const pauseActivityTool = defineTool({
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

const setDefaultResumeLevelTool = defineTool({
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
