import {
  parseToolArguments,
  type AgentLoopTool,
  type AgentLoopToolContext,
  type AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import { describeBrowserError } from "@nestor/contracts";
import { createVisualPageTools } from "./visual-page-tools";
import { createKeyboardTools } from "./keyboard-tools";
import { createTabTools } from "./tab-tools";
import {
  createAccountCredentialTools,
  createSavedLoginTools,
  createVaultPageReader,
} from "./account-credential-tool";
import {
  rememberVerificationSecret,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import { TEXT_RETENTION_MS, textRetentionError } from "./apply/text-retention";
import type { ApplyFormObservation, ApplyPageHands } from "./apply/types";
import { describeObservation } from "./apply/page/page-changes";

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

export interface PageToolPolicy {
  /**
   * How a page view is written for the model. Defaults to the full view; a
   * host can send a leaner one or say a view is unchanged.
   */
  describe?: (observation: ApplyFormObservation) => string;
  /** Optional presentation for a view returned by scrolling. */
  describeScroll?: (observation: ApplyFormObservation) => string;
  /** Explicit observe always provides a complete, independently readable view. */
  describeFull?: (observation: ApplyFormObservation) => string;
}

export interface PageToolsState {
  /** The page as the model last saw it. */
  observation: ApplyFormObservation | null;
  /** Every address the run has been on, oldest first, without duplicates. */
  visitedUrls: string[];
}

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

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function ok(content: string, progress = false): AgentLoopToolOutcome {
  return { kind: "ok", content, progress };
}

export function createPageTools(
  hands: ApplyPageHands,
  policy: PageToolPolicy = {},
): PageTools {
  const state: PageToolsState = {
    observation: null,
    visitedUrls: [],
  };
  const describe = policy.describe ?? describeObservation;

  const remember = (
    observation: ApplyFormObservation,
  ): ApplyFormObservation => {
    state.observation = observation;
    if (observation.url && !state.visitedUrls.includes(observation.url)) {
      state.visitedUrls.push(observation.url);
    }
    return observation;
  };
  const observe = async (): Promise<ApplyFormObservation> =>
    remember(await hands.observe());

  const typeField = async (ref: string, text: string) => {
    const before = state.observation ?? (await observe());
    const control = before.controls.find((entry) => entry.ref === ref);
    if (
      control?.credentialRole === "one_time_code" ||
      wasObservedInPrivateMailbox(text)
    )
      rememberVerificationSecret(text);
    const written = await hands.fillText(ref, text);
    if (!written.ok)
      return {
        ok: false,
        content: `The field would not take that: ${written.error}`,
      };
    await hands.wait(TEXT_RETENTION_MS);
    const after = await observe();
    const error = control
      ? textRetentionError(before, after, control, text)
      : "The field is no longer on this page.";
    return error
      ? { ok: false, content: `The field would not take that: ${error}` }
      : { ok: true, content: `Typed into ${ref}.` };
  };

  /**
   * After anything that may have moved the page: bring in a tab it opened,
   * check the address is allowed, and show the model where it is now.
   */
  const settle = async (lead: string): Promise<AgentLoopToolOutcome> => {
    let observation = await observe();
    const notes: string[] = [lead];
    const newest = observation.openedTabs[observation.openedTabs.length - 1];
    if (!observation.accountWindow && newest && hands.adoptOpenedTab) {
      const adopted = await hands.adoptOpenedTab(newest.index);
      observation = await observe();
      notes.push(
        adopted.ok
          ? `That opened ${adopted.url} in a new tab; this link was followed in the current working tab. Use open_tab for an auxiliary page that must stay separate, such as Gmail.`
          : `That tried to open a new tab, which could not be brought here: ${adopted.error}`,
      );
    }
    return ok(
      `${notes.join(" ")}\n\nThe page now:\n\n${describe(observation)}`,
      true,
    );
  };

  const refreshVaultPage = createVaultPageReader(observe, describe);
  const tools: AgentLoopTool[] = [
    ...createVisualPageTools(hands, observe, describe),
    ...createKeyboardTools(hands, observe, describe).map((tool) =>
      tool.definition.function.name === "press_key"
        ? {
            ...tool,
            // Enter on a link can open a tab; bring it in like a click does.
            execute: async (raw: string, context: AgentLoopToolContext) => {
              const outcome = await tool.execute(raw, context);
              const seen = state.observation;
              if (
                outcome.kind !== "ok" ||
                outcome.status === "failed" ||
                !seen?.openedTabs.length ||
                seen.accountWindow ||
                !hands.adoptOpenedTab
              )
                return outcome;
              const lead = outcome.content.split("\n")[0] ?? "Pressed the key.";
              return settle(lead);
            },
          }
        : tool,
    ),
    {
      definition: {
        type: "function",
        function: {
          name: "fill_saved_credentials",
          description:
            "Try saved username and password autofill for this form without submitting or returning secrets. Check the returned page. To choose a login or fill a password alone, use list_saved_logins and fill_saved_login.",
          parameters: { type: "object", properties: {} },
        },
      },
      describeError: () => "The vault could not prepare this sign-in form.",
      execute: async (_raw, context) => {
        context.signal?.throwIfAborted();
        const current = await observe();
        context.signal?.throwIfAborted();
        const filled =
          current.url && hands.prepareBrowserCredentials
            ? await hands.prepareBrowserCredentials(current.url)
            : false;
        return ok(
          `${filled ? "The vault filled saved sign-in fields." : "Autofill did not complete. A saved login may still be available through list_saved_logins."}\n${await refreshVaultPage()}`,
        );
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "observe",
          description:
            "Look at the whole page: its address, headings, every visible field, every button, every link with where it goes, anything else clickable, tabs the page opened, and an excerpt of the text. Nothing is filtered — what a person could see, you can see. Start here and look again whenever the page changes.",
          parameters: { type: "object", properties: {} },
        },
      },
      execute: async () =>
        ok((policy.describeFull ?? describe)(await observe())),
    },
    {
      definition: {
        type: "function",
        function: {
          name: "read_text",
          description:
            "Read the full text of the page, or of one element, when the excerpt in observe was not enough.",
          parameters: {
            type: "object",
            properties: {
              ref: {
                type: "string",
                description:
                  "Optional handle of one element. Omit for the whole page.",
              },
            },
          },
        },
      },
      execute: async (raw) => {
        const ref = asString(parseToolArguments(raw).ref);
        const text = await hands.readText(ref ?? undefined);
        return ok(text || "That has no text.");
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "navigate",
          description:
            "Go to a web address: one you read on the page, or one you saw earlier.",
          parameters: {
            type: "object",
            properties: {
              url: { type: "string" },
              fresh: {
                type: "boolean",
                description:
                  "Open this address with a fresh GET even if already there. The default keeps current edits. A fresh read discards unsaved edits.",
              },
              reason: {
                type: "string",
                description:
                  "If this leaves the site the run is on: exactly why it serves the goal, what on the page points there, and what you expect to find. The application model decides.",
              },
            },
            required: ["url"],
          },
        },
      },
      execute: async (raw) => {
        const args = parseToolArguments(raw);
        const url = asString(args.url);
        if (!url) return ok("navigate needs a url.");
        if (/[<>{}]/u.test(url)) {
          return ok(
            `${url} is a pattern with a placeholder in it, not an address. Use a real address you read on the page, or press the link that leads there.`,
          );
        }
        if (args.fresh !== undefined && typeof args.fresh !== "boolean")
          return ok("navigate fresh must be a boolean.");
        const moved = args.fresh
          ? await hands.navigate(url, { fresh: true })
          : await hands.navigate(url);
        if (!moved.ok) {
          return ok(
            `${url} would not open: ${moved.error}\n\nThe page now:\n\n${describe(await observe())}`,
          );
        }
        return settle(`Opened ${moved.url}.`);
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "follow_link",
          description:
            "Open what a link points at, in this same tab, whether or not the site wanted it in a new one. This is how you get from a listing to the form or page that belongs to it, including onto a different site.",
          parameters: {
            type: "object",
            properties: {
              ref: {
                type: "string",
                description: "The link handle, such as l4.",
              },
              reason: {
                type: "string",
                description:
                  "If this leaves the site the run is on: exactly why it serves the goal, what on the page points there, and what you expect to find. The application model decides.",
              },
            },
            required: ["ref"],
          },
        },
      },
      execute: async (raw) => {
        const args = parseToolArguments(raw);
        const ref = asString(args.ref);
        if (!ref) return ok("follow_link needs the link handle in ref.");
        const link = state.observation?.links.find(
          (entry) => entry.ref === ref,
        );
        const moved = await hands.followLink(ref);
        if (!moved.ok) {
          return ok(
            `That link would not open: ${moved.error}\n\nThe page now:\n\n${describe(await observe())}`,
          );
        }
        return settle(
          `Followed ${link?.label ? `"${link.label}"` : "the link"} to ${moved.url}.`,
        );
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "click",
          description:
            "Press anything on the page: a button, a link, a card, a tab, a cookie banner's Accept, the close cross on a chat widget. If a person could click it, you can.",
          parameters: {
            type: "object",
            properties: {
              ref: {
                type: "string",
                description: "Any handle from observe: a3, l7, e12, c2.",
              },
              reason: {
                type: "string",
                description:
                  "If this leaves the site the run is on: exactly why it serves the goal, what on the page points there, and what you expect to find. The application model decides.",
              },
            },
            required: ["ref"],
          },
        },
      },
      execute: async (raw) => {
        const args = parseToolArguments(raw);
        const ref = asString(args.ref);
        if (!ref) return ok("click needs the handle of what to press in ref.");
        const seen = state.observation;
        const label =
          seen?.actions.find((entry) => entry.ref === ref)?.label ??
          seen?.links.find((entry) => entry.ref === ref)?.label ??
          seen?.clickables.find((entry) => entry.ref === ref)?.label ??
          ref;
        const pressed = await hands.clickElement(ref);
        if (!pressed.ok) {
          return ok(
            `"${label}" would not press: ${pressed.error}\n\nThe page now:\n\n${(policy.describeFull ?? describe)(await observe())}`,
          );
        }
        const before = seen?.signature ?? "";
        const outcome = await settle(`Pressed "${label}".`);
        // A press that changed nothing on the page is not progress, and the
        // model is told so rather than left to press it again.
        if (
          outcome.kind === "ok" &&
          outcome.progress === true &&
          state.observation &&
          state.observation.signature === before
        ) {
          // Reuse the view settle already wrote: describing the page twice
          // would let a host's "unchanged" note point at a view never sent.
          const marker = "\n\nThe page now:\n\n";
          const at = outcome.content.indexOf(marker);
          const view =
            at >= 0
              ? outcome.content.slice(at + marker.length)
              : describe(state.observation);
          return ok(
            `Pressed "${label}", and the page did not change. If it should have, something may be covering it or it may need a moment; otherwise try another way.${marker}${view}`,
          );
        }
        return outcome;
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "type",
          description: "Type into a field, replacing what is there.",
          parameters: {
            type: "object",
            properties: {
              ref: { type: "string" },
              text: { type: "string" },
            },
            required: ["ref", "text"],
          },
        },
      },
      execute: async (raw) => {
        const args = parseToolArguments(raw);
        const ref = asString(args.ref);
        const text = typeof args.text === "string" ? args.text : null;
        if (!ref || text === null) return ok("type needs ref and text.");
        const written = await typeField(ref, text);
        if (!written.ok) return ok(written.content);
        return ok(
          `${written.content} The page now:\n\n${describe(state.observation!)}`,
          true,
        );
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "select",
          description:
            "Choose an option in a list or dropdown by its exact label.",
          parameters: {
            type: "object",
            properties: {
              ref: { type: "string" },
              option: { type: "string" },
            },
            required: ["ref", "option"],
          },
        },
      },
      execute: async (raw) => {
        const args = parseToolArguments(raw);
        const ref = asString(args.ref);
        const option = asString(args.option);
        if (!ref || !option) return ok("select needs ref and option.");
        const chosen = await hands.chooseOption(ref, option);
        if (!chosen.ok) {
          return ok(
            `The list did not take "${option}": ${chosen.error}${chosen.offeredOptions?.length ? ` It offers: ${chosen.offeredOptions.join(", ")}.` : ""}`,
          );
        }
        return ok(
          `Chose "${option}" in ${ref}. The page now:\n\n${describe(await observe())}`,
          true,
        );
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "set_checkbox",
          description: "Tick or untick a checkbox or radio.",
          parameters: {
            type: "object",
            properties: {
              ref: { type: "string" },
              checked: { type: "boolean" },
            },
            required: ["ref", "checked"],
          },
        },
      },
      execute: async (raw) => {
        const args = parseToolArguments(raw);
        const ref = asString(args.ref);
        if (!ref) return ok("set_checkbox needs ref.");
        const set = await hands.setToggle(ref, args.checked !== false);
        if (!set.ok) return ok(`The box would not change: ${set.error}`);
        return ok(
          `${args.checked !== false ? "Ticked" : "Unticked"} ${ref}. The page now:\n\n${describe(await observe())}`,
          true,
        );
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "scroll",
          description:
            "Move the page, for content that only loads or appears when you scroll.",
          parameters: {
            type: "object",
            properties: {
              direction: {
                type: "string",
                enum: ["down", "up", "top", "bottom"],
              },
            },
            required: ["direction"],
          },
        },
      },
      execute: async (raw) => {
        const direction = asString(parseToolArguments(raw).direction) ?? "down";
        const allowed = ["down", "up", "top", "bottom"] as const;
        const chosen = allowed.find((entry) => entry === direction) ?? "down";
        await hands.scroll(chosen);
        return ok(
          `Scrolled ${chosen}. The page now:\n\n${(policy.describeScroll ?? describe)(await observe())}`,
        );
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "wait",
          description:
            "Wait for a page that is still settling, then look again.",
          parameters: {
            type: "object",
            properties: {
              milliseconds: {
                type: "number",
                description:
                  "How long to wait, in milliseconds. Choose from the page state.",
              },
            },
          },
        },
      },
      isWait: true,
      execute: async (raw) => {
        const requested = parseToolArguments(raw).milliseconds;
        const milliseconds =
          typeof requested === "number" ? Math.max(0, requested) : 1_000;
        await hands.wait(milliseconds);
        return ok(
          `Waited ${Math.round(milliseconds)}ms. The page now:\n\n${describe(await observe())}`,
        );
      },
    },
    {
      definition: {
        type: "function",
        function: {
          name: "go_back",
          description: "Go back, when a link turned out to be the wrong way.",
          parameters: { type: "object", properties: {} },
        },
      },
      execute: async () => {
        const back = await hands.goBack();
        if (!back.ok) {
          return ok(
            `Could not go back: ${back.error}\n\nThe page now:\n\n${describe(await observe())}`,
          );
        }
        return settle(`Went back to ${back.url}.`);
      },
    },
  ];

  return {
    tools: [
      ...tools,
      ...createTabTools(hands, remember, describe),
      ...createAccountCredentialTools(hands, refreshVaultPage),
      ...createSavedLoginTools(hands, refreshVaultPage),
    ].map((tool) => ({
      ...tool,
      failureKind: "browser" as const,
      describeError:
        tool.describeError ??
        ((error: unknown) =>
          describeBrowserError(error, "The browser did not respond.")),
    })),
    state,
    observe,
    typeField,
  };
}
