import type { AgentLoopTool } from "@nestor/agent-runtime";
import { createFieldTools } from "./field-tools";
import { createKeyboardTools } from "./keyboard-tools";
import { createMoveTools, goBackTool, settleAfterKeyPress } from "./move-tools";
import {
  OpenPage,
  type PageToolPolicy,
  type PageToolsState,
} from "./open-page";
import {
  createAccountCredentialTools,
  createSavedLoginTools,
  createVaultPageReader,
} from "./saved-login-tools";
import { createTabTools } from "./tab-tools";
import {
  asNonBlank,
  ok,
  ONE_ELEMENT,
  pageTool,
  SCROLL_DIRECTION,
  scrollDirection,
  waitMilliseconds,
  withBrowserErrors,
} from "./tool-kit";
import { createVisualPageTools } from "./visual-tools";
import type { ApplyFormObservation, ApplyPageHands } from "../page/page-types";

/**
 * The ordinary powers a person has in a browser, as tools.
 *
 * One pack, shared by every agent that works a web page: look at the whole
 * page, read it, go to an address, follow a link, press anything, type,
 * choose, tick, scroll, wait, go back. Nothing here decides what a page
 * means or which button matters; that is the model's, with the whole page
 * in front of it.
 *
 * What is added is only what the harness can see and the model cannot: a
 * tab the page opened is brought into the working tab and reported;
 * navigation and page facts are returned for the model to judge. The browser
 * resolves the actual control; unrelated page changes do not veto an action.
 */

export interface PageTools {
  tools: AgentLoopTool[];
  state: PageToolsState;
  /** Reads the page and remembers it as what the model has seen. */
  observe: () => Promise<ApplyFormObservation>;
  /** The same verified edit for individual writes and model-selected batches. */
  typeField: (
    ref: string,
    text: string,
  ) => Promise<{ ok: boolean; content: string }>;
}

export function createPageTools(
  hands: ApplyPageHands,
  policy: PageToolPolicy = {},
): PageTools {
  const page = new OpenPage(hands, policy);
  const { observe, describe } = page;
  const refreshVaultPage = createVaultPageReader(observe, describe);
  const tools = [
    ...createVisualPageTools(hands, observe, describe),
    ...createKeyboardTools(hands, observe, describe).map((tool) =>
      settleAfterKeyPress(page, tool),
    ),
    autofillTool(page, refreshVaultPage),
    ...lookTools(page),
    ...createMoveTools(page),
    ...createFieldTools(page),
    ...settlingTools(page),
    goBackTool(page),
    ...createTabTools(hands, page.remember, describe),
    ...createAccountCredentialTools(hands, refreshVaultPage),
    ...createSavedLoginTools(hands, refreshVaultPage),
  ];
  return {
    tools: withBrowserErrors(tools, "The browser did not respond."),
    state: page.state,
    observe,
    typeField: page.typeField,
  };
}

function lookTools(page: OpenPage): AgentLoopTool[] {
  return [
    pageTool(
      {
        name: "observe",
        description:
          "Look at the whole page: its address, headings, every visible field, every button, every link with where it goes, anything else clickable, tabs the page opened, and an excerpt of the text. Nothing is filtered — what a person could see, you can see. Start here and look again whenever the page changes.",
      },
      async () => ok(page.describeFull(await page.observe())),
    ),
    pageTool(
      {
        name: "read_text",
        description:
          "Read the full text of the page, or of one element, when the excerpt in observe was not enough.",
        properties: ONE_ELEMENT,
      },
      async (args) =>
        ok(
          (await page.hands.readText(asNonBlank(args.ref) ?? undefined)) ||
            "That has no text.",
        ),
    ),
  ];
}

function settlingTools(page: OpenPage): AgentLoopTool[] {
  return [
    pageTool(
      {
        name: "scroll",
        description:
          "Move the page, for content that only loads or appears when you scroll.",
        properties: SCROLL_DIRECTION,
        required: ["direction"],
      },
      async (args) => {
        const direction = scrollDirection(args);
        await page.hands.scroll(direction);
        return ok(
          `Scrolled ${direction}. The page now:\n\n${page.describeScroll(await page.observe())}`,
        );
      },
    ),
    {
      ...pageTool(
        {
          name: "wait",
          description:
            "Wait for a page that is still settling, then look again.",
          properties: {
            milliseconds: {
              type: "number",
              description:
                "How long to wait, in milliseconds. Choose from the page state.",
            },
          },
        },
        async (args) => {
          const milliseconds = waitMilliseconds(args);
          await page.hands.wait(milliseconds);
          return ok(
            `Waited ${Math.round(milliseconds)}ms. The page now:\n\n${page.describe(await page.observe())}`,
          );
        },
      ),
      isWait: true,
    },
  ];
}

function autofillTool(
  page: OpenPage,
  refreshVaultPage: () => Promise<string>,
): AgentLoopTool {
  return {
    ...pageTool(
      {
        name: "fill_saved_credentials",
        description:
          "Try saved username and password autofill for this form without submitting or returning secrets. Check the returned page. To choose a login or fill a password alone, use list_saved_logins and fill_saved_login.",
      },
      async (_args, context) => {
        context.signal?.throwIfAborted();
        const current = await page.observe();
        context.signal?.throwIfAborted();
        const filled =
          current.url && page.hands.prepareBrowserCredentials
            ? await page.hands.prepareBrowserCredentials(current.url)
            : false;
        return ok(
          `${filled ? "The vault filled saved sign-in fields." : "Autofill did not complete. A saved login may still be available through list_saved_logins."}\n${await refreshVaultPage()}`,
        );
      },
    ),
    describeError: () => "The vault could not prepare this sign-in form.",
  };
}
