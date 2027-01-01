import type { AssistantScreen } from "@nestor/contracts";
import { z } from "zod";
import type {
  AssistantToolDefinition,
  AssistantToolGroup,
} from "../turns/tool-kit";
import { assistantToolGroupValues, defineTool, json } from "../turns/tool-kit";
import { applicationTools } from "./application-tools";
import { browserTools } from "./browser/browser-tools";
import { jobsTools } from "./jobs-tools";

import { registeredActionTools } from "./registered-action-tools";
import { settingsTools } from "./workspace/settings-tools";
import { workspaceTools } from "./workspace/workspace-tools";
import {
  AssistantRecommendedSourceSchema,
  AssistantRecommendedSourcesPartSchema,
} from "@nestor/contracts";
import { assistantToolParameters } from "../actions/command-tools";
import { plural } from "./job-and-tool-display";
import { readProfileTool } from "./profile/read-profile";
import { editProfileTool } from "./profile/edit-profile";
import {
  finishProfileSetupTool,
  reviewImportSuggestionsTool,
} from "./profile/profile-setup-tools";
import { undoChangeTool } from "./profile/undo-profile-change";
import {
  listDocumentsTool,
  readDocumentTool,
  importResumeTool,
} from "./profile/profile-document-tools";

export { undoReceipt } from "./profile/undo-profile-change";

const recommendJobSourcesInput = AssistantRecommendedSourcesPartSchema.omit({
  type: true,
}).extend({
  sources: z
    .array(AssistantRecommendedSourceSchema.omit({ provider: true }))
    .min(1),
});

const recommendJobSourcesTool = defineTool({
  name: "recommend_job_sources",
  group: "jobs",
  effect: "read",
  description:
    "Show job sites for the person to compare and select without adding them. Summarize the search, give public HTTP(S) job-page URLs, labels, reasons (in plain human English stating where the evidence came from — e.g. 'active direct ATS feed' vs careers page vs browser check — and openings posted in the last 30 days vs older than 30 days and total raw listings when observed; never include raw JSON camelCase keys like activeFeedVerified, recent30d, olderThan30d, or unsavedRecent30d) and regions, and include a linked example only when observed, with its posted date when the page shows one. Prefer fresh (posted in the last 30 days), open, relevant openings outside saved jobs (from probe_job_sources readFreshUnsaved); never cite an older-than-30-days or expired posting as active hiring. Explain overlap, staleness and uncertainty plainly. Showing the card does not verify sites or openings. The person can compare openings, save specific postings to Found, or optionally add/undo selected sites.",
  input: recommendJobSourcesInput,
  parameters: assistantToolParameters(recommendJobSourcesInput),
  label: () => "Showing recommended job sites",
  execute({ summary, sources }, { session }) {
    session.assertCurrent();
    return Promise.resolve({
      summary: `Presented ${plural(sources.length, "job site")} for selection. No sites added.`,
      parts: [{ type: "recommended_sources", summary, sources }],
    });
  },
});

const profileTools = [
  readProfileTool,
  editProfileTool,
  finishProfileSetupTool,
  undoChangeTool,
  reviewImportSuggestionsTool,
];

const fileTools = [
  listDocumentsTool,
  readDocumentTool,
  importResumeTool,
];

/**
 * The tool catalog (plan §6). Every group is present in a fixed order so the
 * prompt prefix and schemas stay cacheable. Grouped mode starts with a small
 * read catalog; load_tools adds exact schemas for the requested work.
 */
const ASSISTANT_TOOL_GROUPS: Record<
  AssistantToolGroup,
  readonly AssistantToolDefinition[]
> = {
  workspace: workspaceTools,
  profile: profileTools,
  files: fileTools,
  resume: [],
  jobs: [...jobsTools, recommendJobSourcesTool],
  applications: applicationTools,
  tracking: [],
  settings: settingsTools,
  browser: browserTools,
};

for (const tool of registeredActionTools) {
  ASSISTANT_TOOL_GROUPS[tool.group] = [
    ...ASSISTANT_TOOL_GROUPS[tool.group],
    tool,
  ];
}

export type AssistantCatalogMode = "flat" | "grouped";

const COMMON_TOOLS = [
  "open_in_app",
  "action_write_clipboard_text",
  "read_result",
  "ask_person",
  "list_needs_you",
  "undo_change",
  "list_jobs",
];
// Keep orientation and the current screen's small actions available. Large
// edit schemas load by exact name once the person's request needs them.
const SCREEN_TOOLS: Partial<Record<AssistantScreen, string[]>> = {
  home: ["get_workspace_summary", "follow_work"],
  profile: [
    "read_profile",
    "get_profile",
    "list_profile_records",
    "get_profile_record",
    "get_profile_goals",
    "list_site_yield",
    "list_source_leads",
    "save_source_openings",
    "finish_profile_setup",
  ],
  setup: ["read_profile", "finish_profile_setup", "list_documents"],
  discovery: [
    "daily_run_report",
    "list_sites",
    "list_site_yield",
    "list_source_leads",
    "save_source_openings",
    "search_status",
    "follow_work",
  ],
  review_queue: ["get_resume", "follow_work"],
  resume_studio: ["get_resume"],
  applications: [
    "list_applications",
    "list_application_work",
    "applications_for_jobs",
    "send_application",
    "follow_work",
  ],
  actions: [
    "get_need",
    "read_need_questions",
    "suggest_need_answers",
    "read_profile",
    "list_form_answers",
    "get_form_answer",
  ],
  settings: ["get_settings"],
  browser: ["browser_observe"],
};

function toolLoadResult(input: {
  names: readonly string[];
  menu: readonly AssistantToolDefinition[];
  unknownNames?: readonly string[];
  offered?: ReadonlySet<string>;
  requestedNames?: readonly string[];
  loadedGroups?: readonly AssistantToolGroup[];
  menuGroups?: readonly AssistantToolGroup[];
  emptyGroups?: readonly AssistantToolGroup[];
  empty?: boolean;
}) {
  const offered = input.offered ?? new Set<string>();
  const unknownNames = input.unknownNames ?? [];
  const requested = new Set(input.requestedNames ?? []);
  // Whole groups are named once; their tools are already listed in the menu.
  const added = input.names.filter(
    (name) => requested.has(name) && !offered.has(name),
  );
  const already = [
    ...new Set(
      (input.requestedNames ?? []).filter((name) => offered.has(name)),
    ),
  ];
  const parts = [
    added.length
      ? `Now callable: ${added.join(", ")}.`
      : input.empty
        ? "Nothing was requested; pass exact tool names or groups."
        : null,
    input.loadedGroups?.length
      ? `Every tool in ${input.loadedGroups.join(", ")} is now callable (listed in availableTools).`
      : null,
    already.length ? `Already callable: ${already.join(", ")}.` : null,
    input.menuGroups?.length
      ? `${input.menuGroups.length === 1 ? "Group" : "Groups"} ${input.menuGroups.join(", ")} ${input.menuGroups.length === 1 ? "is" : "are"} too large to load whole, so ${input.menuGroups.length === 1 ? "its" : "their"} tools are listed in availableTools; load the ones you need by exact name; entries with callable true can be called now.`
      : null,
    input.emptyGroups?.length
      ? `No tools are available here in: ${input.emptyGroups.join(", ")}.`
      : null,
    unknownNames.length
      ? `Unavailable names: ${unknownNames.join(", ")}. Use the matching names below; valid names in this request were still loaded.`
      : null,
  ].filter((part): part is string => part !== null);
  return {
    summary: parts.length ? parts.join(" ") : "No tools changed.",
    data: {
      names: [...input.names],
      unknownNames: [...unknownNames],
      availableTools: input.menu.map(({ name, description }) =>
        offered.has(name) || input.names.includes(name)
          ? { name, callable: true }
          : { name, description: description.slice(0, 100) },
      ),
    },
  };
}

const loadToolsTool = defineTool({
  name: "load_tools",
  group: "workspace",
  description:
    "Load more tools by name or group for this turn. Large groups show a menu. Misspelled names return suggestions. Groups cover profile (preferences, setup), files (imports, exports), resume (write, edit, approve, history, PDF), jobs (search, shortlist, hide, sources), applications (forms, letters, send), tracking (statuses, notes, replies, reminders, interviews, outcomes by what was sent, tags, views, CSV, Undo), settings (Apply, AI, appearance, reset, alerts), browser (lent tab) and workspace (Home, response rate, Activity, questions, navigation, clipboard).",
  parameters: json.object({
    groups: json.array(json.enumOf(assistantToolGroupValues)),
    names: json.ids(
      "Load exact tool names when known, to keep the prompt small.",
    ),
  }),
  input: z.object({
    groups: z.array(z.enum(assistantToolGroupValues)).default([]),
    names: z.array(z.string().min(1)).optional(),
  }),
  label: () => "Loading more tools",
  effect: "read",
  execute(input) {
    return Promise.resolve(
      toolLoadResult({
        names: input.names ?? [],
        menu: input.groups.flatMap((group) => ASSISTANT_TOOL_GROUPS[group]),
        requestedNames: input.names ?? [],
        empty: !input.groups.length && !input.names?.length,
      }),
    );
  },
});

export function buildAssistantToolCatalog(options: {
  commands?: readonly AssistantToolDefinition[];
  mode: AssistantCatalogMode;
  browserAvailable: boolean;
  screen?: AssistantScreen | null;
  loadedGroups?: readonly AssistantToolGroup[];
  loadedToolNames?: readonly string[];
  onLoadToolNames?: (names: readonly string[]) => void;
}): AssistantToolDefinition[] {
  const commands = options.commands ?? [];
  const commandNames = new Set(
    commands.flatMap((tool) => [tool.name, ...(tool.replaces ?? [])]),
  );
  const groupTools = (group: AssistantToolGroup) => [
    ...ASSISTANT_TOOL_GROUPS[group].filter(
      (tool) => !commandNames.has(tool.name),
    ),
    ...commands.filter((tool) => tool.group === group),
  ];
  const include = (group: AssistantToolGroup) =>
    group !== "browser" || options.browserAvailable;
  if (options.mode === "flat") {
    return assistantToolGroupValues.filter(include).flatMap(groupTools);
  }
  const groups = new Set(options.loadedGroups ?? []);
  const initialNames = new Set([
    ...COMMON_TOOLS,
    ...(SCREEN_TOOLS[options.screen ?? "other"] ?? []),
    ...(options.loadedToolNames ?? []),
  ]);
  // Names this loader added, so a repeated request is reported as already callable.
  const loadedThisTurn = new Set<string>();
  const tools = assistantToolGroupValues
    .filter(include)
    .flatMap((group) =>
      groupTools(group).filter(
        (tool) => groups.has(group) || initialNames.has(tool.name),
      ),
    );
  return [
    ...tools,
    {
      ...loadToolsTool,
      execute(input: z.infer<typeof loadToolsTool.input>) {
        const all = assistantToolGroupValues
          .filter(include)
          .flatMap(groupTools);
        const available = new Set(all.map((tool) => tool.name));
        const unknown = (input.names ?? []).filter(
          (name) => !available.has(name),
        );
        const discovered = input.groups.filter(include).flatMap(groupTools);
        const menuGroups: AssistantToolGroup[] = [];
        const wholeGroups: AssistantToolGroup[] = [];
        const emptyGroups = input.groups.filter(
          (group) => !include(group) || groupTools(group).length === 0,
        );
        const smallGroups = input.groups.filter(include).flatMap((group) => {
          const catalog = groupTools(group);
          // Bound schema expansion, including the large complete-draft schema.
          // The tracking group loads whole (about 12,050 bytes since its
          // filters name every lane and outcomes joined it); resume, at
          // about 16,700, stays a menu.
          const bytes = JSON.stringify(
            catalog.map(({ name, description, parameters }) => ({
              name,
              description,
              parameters,
            })),
          ).length;
          if (!catalog.length) return [];
          if (bytes <= 13_000) {
            wholeGroups.push(group);
            return catalog.map((tool) => tool.name);
          }
          menuGroups.push(group);
          return [];
        });
        const names = [
          ...new Set([
            ...(input.names ?? []).filter((name) => available.has(name)),
            ...smallGroups,
          ]),
        ];
        const offered = new Set([...initialNames, ...loadedThisTurn]);
        options.onLoadToolNames?.(names);
        const matches = unknown.flatMap((query) => {
          const words = query
            .toLowerCase()
            .split(/[^a-z0-9]+/u)
            .filter(Boolean);
          return all
            .map((tool) => ({
              tool,
              score: words.filter((word) => tool.name.includes(word)).length,
            }))
            .filter(({ score }) => score > 0)
            .sort(
              (a, b) =>
                b.score - a.score || a.tool.name.localeCompare(b.tool.name),
            )
            .slice(0, 5)
            .map(({ tool }) => tool);
        });
        const menu = [
          ...new Map(
            [...discovered, ...matches].map((tool) => [tool.name, tool]),
          ).values(),
        ];
        const result = toolLoadResult({
          names,
          menu,
          unknownNames: unknown,
          offered,
          requestedNames: input.names ?? [],
          loadedGroups: wholeGroups,
          menuGroups,
          emptyGroups,
          empty: !input.groups.length && !input.names?.length,
        });
        for (const name of names) loadedThisTurn.add(name);
        return Promise.resolve(result);
      },
    },
  ];
}

/** Every tool name, for the action inventory check. */
export function listAllAssistantToolNames(): string[] {
  return assistantToolGroupValues.flatMap((group) =>
    ASSISTANT_TOOL_GROUPS[group].map((tool) => tool.name),
  );
}
