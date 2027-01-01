import {
  createApplyPageHands,
  createPageTools,
  type PageTools,
} from "@nestor/browser-agent";
import { type ApplyRawPageHands } from "@nestor/contracts";
import { z } from "zod";
import type { AssistantBrowserLease } from "../../assistant-browser-port";
import {
  AssistantToolError,
  defineTool,
  type AssistantToolDefinition,
} from "../../turns/tool-kit";
import { leaseFor } from "./browser-page-access";

/**
 * The browser tools work in the tab the person lent (ADR 0038): its
 * observation, clicks, typing, keys, scrolling and the tabs the task opens.
 * They share the page-tool pack every Job Finder agent uses. Two things are
 * added for the sidebar: a control that would send an application is never
 * pressed here (sending goes through the application service, checked and
 * recorded), and collecting and saving jobs from the page.
 */

const pageToolsByLease = new WeakMap<AssistantBrowserLease, PageTools>();

export function pageToolsFor(lease: AssistantBrowserLease): PageTools {
  const existing = pageToolsByLease.get(lease);
  if (existing) return existing;
  const tools = createPageTools(createApplyPageHands(lease.hands), {});
  pageToolsByLease.set(lease, tools);
  return tools;
}

/** Tool definitions of the shared pack, read once without a page. */
export const TEMPLATE_HANDS: ApplyRawPageHands = {
  readPage: () => Promise.reject(new Error("template")),
  fillText: () => Promise.reject(new Error("template")),
  chooseOption: () => Promise.reject(new Error("template")),
  setToggle: () => Promise.reject(new Error("template")),
  uploadFile: () => Promise.reject(new Error("template")),
  clickAction: () => Promise.reject(new Error("template")),
  followLink: () => Promise.reject(new Error("template")),
  navigate: () => Promise.reject(new Error("template")),
  clickElement: () => Promise.reject(new Error("template")),
  pressKey: () => Promise.reject(new Error("template")),
  scroll: () => Promise.reject(new Error("template")),
  wait: () => Promise.resolve(),
  goBack: () => Promise.reject(new Error("template")),
  readText: () => Promise.resolve(""),
};

const TEMPLATE = createPageTools(createApplyPageHands(TEMPLATE_HANDS), {});

const LABELS: Record<string, string> = {
  observe: "Looking at the page",
  screenshot: "Looking at the page image",
  pointer: "Using the browser pointer",
  read_text: "Reading the page",
  navigate: "Opening a page",
  follow_link: "Following a link",
  click: "Pressing a control on the page",
  press_key: "Pressing a key",
  type: "Typing into the page",
  select: "Choosing an option",
  set_checkbox: "Ticking a box",
  scroll: "Scrolling the page",
  wait: "Waiting for the page",
  go_back: "Going back",
};

function refuseFinalSend(
  tools: PageTools,
  name: string,
  args: Record<string, unknown>,
  applicationBound: boolean,
): string | null {
  if (!applicationBound) return null;
  const observation = tools.state.observation;
  if (!observation) return null;
  const ref = typeof args.ref === "string" ? args.ref : null;
  if (name === "click" && ref) {
    const action = observation.actions.find((entry) => entry.ref === ref);
    if (action?.kind === "final") {
      return `"${action.label}" sends this application. Sending goes through apply_here, apply_to_jobs and send_application, so it is checked and recorded; it is not pressed from the browser tools.`;
    }
  }
  if (
    name === "press_key" &&
    typeof args.key === "string" &&
    args.key.split("+").some((key) => key.toLowerCase() === "enter") &&
    observation.actions.some((entry) => entry.kind === "final")
  ) {
    return "Pressing Enter in this form could send the application. Sending goes through apply_here, apply_to_jobs and send_application.";
  }
  return null;
}

function forwardedTool(name: string): AssistantToolDefinition | null {
  const template = TEMPLATE.tools.find(
    (tool) => tool.definition.function.name === name,
  );
  if (!template) return null;
  const fn = template.definition.function;
  return defineTool({
    name: `browser_${name}`,
    group: "browser",
    description: `${fn.description} (Browser: the tab the person lent you.)`,
    parameters: fn.parameters,
    input: z.record(z.unknown()),
    label: () => LABELS[name] ?? "Working in the browser",
    effect:
      name === "observe" ||
      name === "read_text" ||
      name === "screenshot" ||
      name === "wait"
        ? "read"
        : "external",
    async execute(input, context) {
      const lease = await leaseFor(context);
      const tools = pageToolsFor(lease);
      const applicationBound = (await lease.isApplicationBound()) === true;
      if (
        (name === "navigate" ||
          name === "go_back" ||
          name === "follow_link" ||
          name === "click" ||
          name === "press_key" ||
          name === "type" ||
          name === "select" ||
          name === "set_checkbox") &&
        applicationBound &&
        (!lease.applicationResultId ||
          ["navigate", "go_back", "follow_link"].includes(name))
      ) {
        throw new AssistantToolError(
          "refused",
          "This tab holds a prepared application. Use browser_use_application to inspect it or open_application to show its exact form. Use browser_open for unrelated pages.",
        );
      }
      if (name !== "observe" && !tools.state.observation) {
        await tools.observe();
      }
      const refusal = refuseFinalSend(tools, name, input, applicationBound);
      if (refusal) {
        return { summary: refusal, status: "refused" };
      }
      context.session.assertCurrent();
      const tool = tools.tools.find(
        (entry) => entry.definition.function.name === name,
      );
      if (!tool)
        throw new AssistantToolError(
          "refused",
          "That browser action is not available.",
        );
      const outcome = await tool.execute(JSON.stringify(input), {
        step: 0,
        signal: context.session.signal,
      });
      if (outcome.kind !== "ok") {
        return { summary: outcome.kind === "stop" ? outcome.reason : "Done." };
      }
      return {
        summary: outcome.content,
        status: outcome.status ?? "done",
        ...(outcome.images ? { images: outcome.images } : {}),
      };
    },
  });
}

export const FORWARDED = [
  "screenshot",
  "pointer",
  "observe",
  "read_text",
  "navigate",
  "follow_link",
  "click",
  "press_key",
  "type",
  "select",
  "set_checkbox",
  "scroll",
  "wait",
  "go_back",
]
  .map(forwardedTool)
  .filter((tool): tool is AssistantToolDefinition => tool !== null);
