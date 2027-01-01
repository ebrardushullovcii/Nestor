import type {
  AgentLoopTool,
  AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import { parseToolArguments } from "@nestor/agent-runtime";
import { BrowserScreenshotInputSchema } from "@nestor/contracts";
import { sanitizeRecordedUrl } from "@nestor/core/run-trace";
import { describeObservation } from "../apply/page/page-changes";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";
import { createKeyboardTools } from "../page-tools/keyboard-tools";
import {
  asNonBlank,
  ok,
  pageTool,
  withBrowserErrors,
} from "../page-tools/tool-kit";
import { type BoardHostScope, isAllowedBoardUrl } from "./board-address";
import {
  lookingTools,
  movingTools,
  ReadOnlyPage,
  typeTool,
} from "./read-only-page";

export function describeBoardPage(page: ApplyFormObservation): string {
  const safeUrl = (raw: string | null | undefined): string =>
    sanitizeRecordedUrl(raw) ?? "[link omitted]";
  return describeObservation({
    ...page,
    url: sanitizeRecordedUrl(page.url),
    tabs: page.tabs?.map((tab) => ({
      ...tab,
      url: safeUrl(tab.url),
    })),
    openedTabs: page.openedTabs.map((tab) => ({
      ...tab,
      url: safeUrl(tab.url),
    })),
    links: page.links.map((link) => ({
      ...link,
      href: safeUrl(link.href),
    })),
  });
}

/** Reading the person's application history on a job site, nothing else. */
export function createReadOnlyBoardTools(
  hands: ApplyPageHands,
  scope: BoardHostScope | null,
) {
  const visitedUrls = new Set<string>();
  const page = new ReadOnlyPage(hands, {
    describe: describeBoardPage,
    onPage: (seen) => {
      if (seen.url && isAllowedBoardUrl(seen.url, scope))
        visitedUrls.add(seen.url);
    },
    credentialRefusal:
      "Board checking is read-only and never logs in or enters passwords or verification codes. If the board requires sign-in, finish with boardStatus 'signed_out'.",
  });
  const settle = (lead: string) => settleAfterMove(page, scope, lead);

  const tools: AgentLoopTool[] = [
    ...boardKeyboardTools(page),
    ...screenshotTools(hands),
    ...lookingTools(page, {
      observe:
        "Look at the current job board page: URL, headings, visible controls, links with destinations, buttons, clickables, and text excerpt.",
      readText:
        "Read the full text of the current job board page or one element when the excerpt in observe was not enough.",
    }),
    navigateTool(page, scope, settle),
    ...openingTools(page, scope, settle),
    typeTool(
      page,
      "Type into a search or filter input on the board's application history page. Never type into login, password, code, message, or application form fields.",
    ),
    selectTool(page, settle),
    ...movingTools(page, {
      scroll:
        "Scroll the board's application list or detail view (including to load more rows).",
      wait: "Wait briefly while the job board finishes loading or fetching more application rows.",
      goBack: "Return to the previous view on the job board.",
    }),
  ];
  return {
    tools: withBrowserErrors(tools, "The job board tab did not respond."),
    observe: page.observe,
    visitedUrls,
  };
}

type Settle = (lead: string) => Promise<AgentLoopToolOutcome>;

/**
 * After anything that may have moved the page: bring in a tab of this board,
 * leave any other tab alone, and come back from a page outside the board.
 */
async function settleAfterMove(
  page: ReadOnlyPage,
  scope: BoardHostScope | null,
  lead: string,
): Promise<AgentLoopToolOutcome> {
  const { hands } = page;
  const notes = [lead];
  let seen = await page.observe();
  const newest = seen.openedTabs[seen.openedTabs.length - 1];
  if (newest) {
    if (isAllowedBoardUrl(newest.url, scope) && hands.adoptOpenedTab) {
      const adopted = await hands.adoptOpenedTab(newest.index);
      seen = await page.observe();
      notes.push(
        adopted.ok
          ? `That opened ${sanitizeRecordedUrl(adopted.url) ?? "a board page"} in a new tab, which was brought here.`
          : `That tried to open a new tab, which could not be brought here: ${adopted.error}`,
      );
    } else {
      await hands.closeAuxiliaryTabs?.().catch(() => undefined);
      const dest = sanitizeRecordedUrl(newest.url) ?? "an external page";
      notes.push(
        `That opened an external tab (${dest}), which board checking did not follow.`,
      );
    }
  }
  if (seen.url && !isAllowedBoardUrl(seen.url, scope)) {
    const dest = sanitizeRecordedUrl(seen.url) ?? "an external page";
    await hands.goBack().catch(() => undefined);
    return page.report(
      `That action navigated outside the board to ${dest} (which may be an external link or an external sign-in redirect), so board checking returned to the board. If you were opening application history or account pages and hit a sign-in redirect, stop and call finish_board_check with boardStatus "signed_out".`,
    );
  }
  return ok(page.withPage(notes.join(" "), seen), true);
}

function boardKeyboardTools(page: ReadOnlyPage): AgentLoopTool[] {
  return createKeyboardTools(page.hands, page.observe, page.describe).map(
    (tool) =>
      tool.definition.function.name !== "type_keys"
        ? tool
        : {
            ...tool,
            execute: async (raw, context) => {
              const ref = asNonBlank(parseToolArguments(raw).ref);
              const refusal = ref && (await page.credentialRefusal(ref));
              return refusal ? ok(refusal) : tool.execute(raw, context);
            },
          },
  );
}

function screenshotTools(hands: ApplyPageHands): AgentLoopTool[] {
  if (!hands.screenshot) return [];
  return [
    {
      definition: {
        type: "function",
        function: {
          name: "screenshot",
          description:
            "See the current viewport of the board page as an image when visual status badges or layout details are unclear from text alone.",
          parameters: {
            type: "object",
            properties: { frame: { type: "string" } },
            additionalProperties: false,
          },
        },
      },
      execute: async (raw, context) => {
        context.signal?.throwIfAborted();
        const parsed = BrowserScreenshotInputSchema.safeParse(
          parseToolArguments(raw),
        );
        if (!parsed.success) {
          return {
            kind: "ok",
            status: "failed",
            content: parsed.error.message,
          };
        }
        const image = await hands.screenshot!(parsed.data.frame);
        return {
          kind: "ok",
          content: `${image.label}. Viewport: ${JSON.stringify(image.viewport)}.`,
          images: [{ dataUrl: image.dataUrl, label: image.label }],
        };
      },
    },
  ];
}

function navigateTool(
  page: ReadOnlyPage,
  scope: BoardHostScope | null,
  settle: Settle,
): AgentLoopTool {
  return pageTool(
    {
      name: "navigate",
      description:
        "Navigate to a same-board URL you observed on the page or boardUrl (supports fresh: true for a clean reload). External URLs outside this job board are blocked.",
      properties: { url: { type: "string" }, fresh: { type: "boolean" } },
      required: ["url"],
    },
    async (args) => {
      const url = asNonBlank(args.url);
      if (!url) return ok("navigate needs a url.");
      if (/[<>{}]/u.test(url)) {
        return ok(
          `${url} is a pattern with a placeholder in it, not a real URL. Use an observed address on this board or follow a link.`,
        );
      }
      if (!isAllowedBoardUrl(url, scope)) {
        return ok(
          "Board checking is read-only on this job board and cannot navigate to external URLs.",
        );
      }
      const moved =
        args.fresh === true
          ? await page.hands.navigate(url, { fresh: true })
          : await page.hands.navigate(url);
      return moved.ok
        ? settle(`Opened ${sanitizeRecordedUrl(moved.url) ?? moved.url}.`)
        : page.report(
            `${sanitizeRecordedUrl(url) ?? url} would not open: ${moved.error}`,
          );
    },
  );
}

function openingTools(
  page: ReadOnlyPage,
  scope: BoardHostScope | null,
  settle: Settle,
): AgentLoopTool[] {
  const refInput = {
    properties: { ref: { type: "string" } },
    required: ["ref"],
  };
  const leadsOut = (href: string | null | undefined) =>
    Boolean(href && !isAllowedBoardUrl(href, scope));
  return [
    pageTool(
      {
        name: "follow_link",
        description:
          "Open a same-board link (such as Applications, Archived, pagination, or an application row) in this tab. External links off the board are blocked.",
        ...refInput,
      },
      async (args) => {
        const ref = asNonBlank(args.ref);
        if (!ref) return ok("follow_link needs ref.");
        const link = page.linkTarget(ref);
        if (leadsOut(link?.href)) {
          return ok(
            "Board checking is read-only on this job board and cannot follow external links.",
          );
        }
        const moved = await page.hands.followLink(ref);
        if (!moved.ok)
          return page.report(`That link would not open: ${moved.error}`);
        return settle(
          `Followed ${link?.label ? `"${link.label}"` : "the board link"}.`,
        );
      },
    ),
    pageTool(
      {
        name: "click",
        description:
          "Click a read-only board control such as an Applications/Archived tab, pagination button, Load more, filter menu, or expandable application row. Never click Sign in, Apply, Submit, Send, Withdraw, or Delete.",
        ...refInput,
      },
      async (args) => {
        const ref = asNonBlank(args.ref);
        if (!ref) return ok("click needs ref.");
        if (leadsOut(page.linkTarget(ref)?.href)) {
          return ok(
            "Board checking is read-only on this job board and cannot open external links.",
          );
        }
        const pressed = await page.hands.clickElement(ref);
        return pressed.ok
          ? settle(`Clicked ${ref}.`)
          : page.report(`Control ${ref} would not click: ${pressed.error}`);
      },
    ),
  ];
}

function selectTool(page: ReadOnlyPage, settle: Settle): AgentLoopTool {
  return pageTool(
    {
      name: "select",
      description:
        "Choose an option in a read-only filter or sort dropdown (for example Active, Archived, All, or Recent).",
      properties: { ref: { type: "string" }, option: { type: "string" } },
      required: ["ref", "option"],
    },
    async (args) => {
      const ref = asNonBlank(args.ref);
      const option = asNonBlank(args.option);
      if (!ref || !option) return ok("select needs ref and option.");
      const chosen = await page.hands.chooseOption(ref, option);
      return chosen.ok
        ? settle(`Selected "${option}" in ${ref}.`)
        : page.report(
            `Could not choose "${option}" in ${ref}: ${chosen.error}`,
          );
    },
  );
}
