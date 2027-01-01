import type { AgentLoopTool } from "@nestor/agent-runtime";
import type { OpenPage } from "./open-page";
import { asNonBlank, ok, pageTool } from "./tool-kit";

const LEAVING_REASON = {
  type: "string",
  description:
    "If this leaves the site the run is on: exactly why it serves the goal, what on the page points there, and what you expect to find. The application model decides.",
};

/** Going somewhere: an address, a link, or anything that can be pressed. */
export function createMoveTools(page: OpenPage): AgentLoopTool[] {
  return [navigateTool(page), followLinkTool(page), clickTool(page)];
}

function navigateTool(page: OpenPage): AgentLoopTool {
  return pageTool(
    {
      name: "navigate",
      description:
        "Go to a web address: one you read on the page, or one you saw earlier.",
      properties: {
        url: { type: "string" },
        fresh: {
          type: "boolean",
          description:
            "Open this address with a fresh GET even if already there. The default keeps current edits. A fresh read discards unsaved edits.",
        },
        reason: LEAVING_REASON,
      },
      required: ["url"],
    },
    async (args) => {
      const url = asNonBlank(args.url);
      if (!url) return ok("navigate needs a url.");
      if (/[<>{}]/u.test(url)) {
        return ok(
          `${url} is a pattern with a placeholder in it, not an address. Use a real address you read on the page, or press the link that leads there.`,
        );
      }
      if (args.fresh !== undefined && typeof args.fresh !== "boolean")
        return ok("navigate fresh must be a boolean.");
      const moved = args.fresh
        ? await page.hands.navigate(url, { fresh: true })
        : await page.hands.navigate(url);
      return moved.ok
        ? page.settle(`Opened ${moved.url}.`)
        : page.reportFailure(`${url} would not open: ${moved.error}`);
    },
  );
}

function followLinkTool(page: OpenPage): AgentLoopTool {
  return pageTool(
    {
      name: "follow_link",
      description:
        "Open what a link points at, in this same tab, whether or not the site wanted it in a new one. This is how you get from a listing to the form or page that belongs to it, including onto a different site.",
      properties: {
        ref: { type: "string", description: "The link handle, such as l4." },
        reason: LEAVING_REASON,
      },
      required: ["ref"],
    },
    async (args) => {
      const ref = asNonBlank(args.ref);
      if (!ref) return ok("follow_link needs the link handle in ref.");
      const label = page.state.observation?.links.find(
        (entry) => entry.ref === ref,
      )?.label;
      const moved = await page.hands.followLink(ref);
      return moved.ok
        ? page.settle(
            `Followed ${label ? `"${label}"` : "the link"} to ${moved.url}.`,
          )
        : page.reportFailure(`That link would not open: ${moved.error}`);
    },
  );
}

function clickTool(page: OpenPage): AgentLoopTool {
  return pageTool(
    {
      name: "click",
      description:
        "Press anything on the page: a button, a link, a card, a tab, a cookie banner's Accept, the close cross on a chat widget. If a person could click it, you can.",
      properties: {
        ref: {
          type: "string",
          description: "Any handle from observe: a3, l7, e12, c2.",
        },
        reason: LEAVING_REASON,
      },
      required: ["ref"],
    },
    async (args) => {
      const ref = asNonBlank(args.ref);
      if (!ref) return ok("click needs the handle of what to press in ref.");
      const seen = page.state.observation;
      const label =
        [seen?.actions, seen?.links, seen?.clickables]
          .map((list) => list?.find((entry) => entry.ref === ref)?.label)
          .find((found) => found != null) ?? ref;
      const pressed = await page.hands.clickElement(ref);
      if (!pressed.ok) {
        return page.reportFailure(
          `"${label}" would not press: ${pressed.error}`,
          page.describeFull,
        );
      }
      const before = seen?.signature ?? "";
      const outcome = await page.settle(`Pressed "${label}".`);
      // A press that changed nothing on the page is not progress, and the
      // model is told so rather than left to press it again.
      if (outcome.kind !== "ok" || page.state.observation?.signature !== before)
        return outcome;
      // Reuse the view settle already wrote: describing the page twice
      // would let a host's "unchanged" note point at a view never sent.
      const marker = "\n\nThe page now:\n\n";
      const view = outcome.content.slice(
        outcome.content.indexOf(marker) + marker.length,
      );
      return ok(
        `Pressed "${label}", and the page did not change. If it should have, something may be covering it or it may need a moment; otherwise try another way.${marker}${view}`,
      );
    },
  );
}

export function goBackTool(page: OpenPage): AgentLoopTool {
  return pageTool(
    {
      name: "go_back",
      description: "Go back, when a link turned out to be the wrong way.",
    },
    async () => {
      const back = await page.hands.goBack();
      return back.ok
        ? page.settle(`Went back to ${back.url}.`)
        : page.reportFailure(`Could not go back: ${back.error}`);
    },
  );
}

/** Enter on a link can open a tab; bring it in like a click does. */
export function settleAfterKeyPress(
  page: OpenPage,
  tool: AgentLoopTool,
): AgentLoopTool {
  if (tool.definition.function.name !== "press_key") return tool;
  return {
    ...tool,
    execute: async (raw, context) => {
      const outcome = await tool.execute(raw, context);
      const seen = page.state.observation;
      if (
        outcome.kind !== "ok" ||
        outcome.status === "failed" ||
        !seen?.openedTabs.length ||
        seen.accountWindow ||
        !page.hands.adoptOpenedTab
      )
        return outcome;
      return page.settle(outcome.content.split("\n")[0] ?? "Pressed the key.");
    },
  };
}
