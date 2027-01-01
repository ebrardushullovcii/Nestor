import {
  UpdateWorkspaceBehaviorInputSchema,
  MEMORY_PER_PAGE_MB,
  SPEED_LEVELS,
  SPEED_LIMIT_BOUNDS,
  resolveSpeedLimits,
  speedLevelValues,
} from "@nestor/contracts";
import { defineTool, json } from "../../turns/tool-kit";
import {
  SETTINGS_LABELS,
  recordSettingsChange,
} from "./settings-change-receipt";

const describeLevel = (level: keyof typeof SPEED_LEVELS) => {
  const limits = SPEED_LEVELS[level];
  return `${limits.searchPages} search pages, ${limits.applyAtOnce} applications at once, ${limits.waitingPages} waiting pages kept open`;
};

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
