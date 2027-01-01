import { z } from "zod";
import { defineTool, json } from "../../turns/tool-kit";
import { getWorkspaceSummaryTool } from "./workspace-summary-tool";
import {
  readResultTool,
  searchConversationTool,
} from "./workspace-result-tool";
import { updatePlanTool, askPersonTool } from "./workspace-planning-tools";
import { followWorkTool } from "./follow-work-tool";
import { openInAppTool } from "../browser/open-in-app-tool";

const reportProgressTool = defineTool({
  name: "report_progress",
  group: "workspace",
  description:
    "Shows the person a short progress note while you keep working, only when there is something new to say (what you found, what is next). Not needed if you already write a sentence alongside your tool calls.",
  parameters: json.object({ text: json.string() }, ["text"]),
  input: z.object({ text: z.string().trim().min(1) }),
  label: () => "Noting progress",
  effect: "read",
  async execute(input, { session }) {
    await session.reportProgress(input.text);
    return { summary: "Shown." };
  },
});

const reportMissingCapabilityTool = defineTool({
  name: "report_missing_capability",
  group: "workspace",
  description:
    "Records an action the person asked you to perform that none of your tools can do, so it can be added. This is a write, not a lookup. Never call for advice-only questions, privacy explanations, or when the person says not to change anything. Then tell the person plainly what you could not do; never claim it was done.",
  parameters: json.object({ description: json.string() }, ["description"]),
  input: z.object({ description: z.string().trim().min(1).max(1_000) }),
  label: () => "Noting something I cannot do yet",
  effect: "local_write",
  async execute(input, { session }) {
    await session.reportGap(input.description);
    return { summary: "Recorded." };
  },
});

export const workspaceTools = [
  getWorkspaceSummaryTool,
  readResultTool,
  searchConversationTool,
  updatePlanTool,
  askPersonTool,
  reportProgressTool,
  reportMissingCapabilityTool,
  openInAppTool,
  followWorkTool,
];
