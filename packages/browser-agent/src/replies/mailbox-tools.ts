import type { AgentLoopTool } from "@nestor/agent-runtime";
import {
  rememberPrivateMailboxText,
  sanitizeRecordedUrl,
  setAuxiliaryVerificationTraceOmitted,
  setVerificationPagePrivate,
} from "@nestor/core/run-trace";
import { describeObservation } from "../apply/page/page-changes";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";
import { createKeyboardTools } from "../page-tools/keyboard-tools";
import {
  asNonBlank,
  ok,
  pageTool,
  withBrowserErrors,
} from "../page-tools/tool-kit";
import {
  lookingTools,
  movingTools,
  ReadOnlyPage,
  typeTool,
} from "./read-only-page";
import { isAllowedMailboxUrl, originOf } from "./reply-text";
import { KNOWN_WEBMAIL_ORIGINS } from "./webmail";

function describeMailboxPage(
  page: ApplyFormObservation,
  mailboxOrigins: ReadonlySet<string>,
): string {
  setVerificationPagePrivate(true);
  setAuxiliaryVerificationTraceOmitted(true);
  rememberPrivateMailboxText(
    [
      page.title,
      ...page.headings.map((h) => h.text),
      page.bodyTextForQuestions ?? page.bodyTextExcerpt,
    ].join("\n"),
  );
  const sanitizeDisplayUrl = (raw: string | null | undefined): string => {
    if (!raw) return "[private page]";
    const origin = originOf(raw);
    if (origin && mailboxOrigins.has(origin)) {
      // Keep same-origin mailbox path visible to the model transiently (never persisted).
      return sanitizeRecordedUrl(raw) ?? raw;
    }
    return sanitizeRecordedUrl(raw) ?? "[private link]";
  };
  return describeObservation({
    ...page,
    url: sanitizeDisplayUrl(page.url),
    tabs: page.tabs?.map((tab) => ({
      ...tab,
      url: sanitizeDisplayUrl(tab.url),
    })),
    openedTabs: page.openedTabs.map((tab) => ({
      ...tab,
      url: sanitizeDisplayUrl(tab.url),
    })),
    links: page.links.map((link) => ({
      ...link,
      href:
        link.href && isAllowedMailboxUrl(link.href, mailboxOrigins)
          ? sanitizeDisplayUrl(link.href)
          : "[external link blocked — read-only mailbox check]",
    })),
  });
}

/** Reading the person's mailbox: look, search, open messages, nothing else. */
export function createReadOnlyMailboxTools(
  hands: ApplyPageHands,
  mailboxOrigins: Set<string>,
  onMailboxUrl?: (url: string) => void,
) {
  const inMailbox = (url: string) => isAllowedMailboxUrl(url, mailboxOrigins);
  const page = new ReadOnlyPage(hands, {
    describe: (seen) => describeMailboxPage(seen, mailboxOrigins),
    onPage: (seen) => {
      if (seen.url && inMailbox(seen.url)) onMailboxUrl?.(seen.url);
    },
    credentialRefusal:
      "Reply checking is read-only and never enters passwords or verification codes. If the mailbox requires sign-in, finish with mailboxStatus 'signed_out'.",
  });

  const tools: AgentLoopTool[] = [
    ...createKeyboardTools(hands, page.observe, page.describe),
    ...lookingTools(
      page,
      {
        observe:
          "Look at the current mailbox page: headings, visible controls, links, buttons, and text excerpt.",
        readText:
          "Read the full text of the current mailbox page or one element when the excerpt in observe was not enough.",
      },
      rememberPrivateMailboxText,
    ),
    navigateTool(page, mailboxOrigins),
    ...openingTools(page, inMailbox),
    typeTool(
      page,
      "Type a search query into the mailbox's search input to find employer messages. Never type into compose/reply fields or password/code inputs.",
    ),
    ...movingTools(page, {
      scroll: "Scroll the mailbox list or message view.",
      wait: "Wait briefly while the mailbox finishes loading.",
      goBack: "Return to the previous mailbox view.",
    }),
  ];
  return {
    tools: withBrowserErrors(tools, "The mailbox tab did not respond."),
    observe: page.observe,
    describe: page.describe,
  };
}

function navigateTool(
  page: ReadOnlyPage,
  mailboxOrigins: Set<string>,
): AgentLoopTool {
  return pageTool(
    {
      name: "navigate",
      description:
        "Navigate within the already signed-in mailbox (for example back to inbox or another signed-in mailbox account URL). External URLs outside the mailbox are blocked.",
      properties: { url: { type: "string" }, fresh: { type: "boolean" } },
      required: ["url"],
    },
    async (args) => {
      const url = asNonBlank(args.url);
      if (!url) return ok("navigate needs a url.");
      const knownWebmail = originOf(url);
      if (knownWebmail && KNOWN_WEBMAIL_ORIGINS.has(knownWebmail)) {
        // Another well-known webmail the person may be signed in to.
        mailboxOrigins.add(knownWebmail);
      }
      if (!isAllowedMailboxUrl(url, mailboxOrigins)) {
        return ok(
          "Reply checking is read-only inside your mailbox and cannot navigate to external links.",
        );
      }
      const moved =
        args.fresh === true
          ? await page.hands.navigate(url, { fresh: true })
          : await page.hands.navigate(url);
      return moved.ok
        ? page.report(`Opened ${moved.url}.`, true)
        : page.report(`${url} would not open: ${moved.error}`);
    },
  );
}

function openingTools(
  page: ReadOnlyPage,
  inMailbox: (url: string) => boolean,
): AgentLoopTool[] {
  const leadsOut = (ref: string) => {
    const href = page.linkTarget(ref)?.href;
    return Boolean(href && !inMailbox(href));
  };
  /** Show where that led; a page outside the mailbox is left again. */
  const settle = async (lead: string, left: string) => {
    const seen = await page.observe();
    if (seen.url && !inMailbox(seen.url)) {
      await page.hands.goBack().catch(() => undefined);
      return page.report(left);
    }
    return ok(page.withPage(lead, seen), true);
  };
  const refInput = {
    properties: { ref: { type: "string" } },
    required: ["ref"],
  };
  return [
    pageTool(
      {
        name: "follow_link",
        description:
          "Open a same-origin mailbox link (such as a message row or folder link) in this tab. External links inside emails are blocked.",
        ...refInput,
      },
      async (args) => {
        const ref = asNonBlank(args.ref);
        if (!ref) return ok("follow_link needs ref.");
        if (leadsOut(ref)) {
          return ok(
            "Reply checking is read-only inside your mailbox and cannot follow external links or RSVP links inside emails.",
          );
        }
        const moved = await page.hands.followLink(ref);
        if (!moved.ok)
          return page.report(`That link would not open: ${moved.error}`);
        return settle(
          "Opened mailbox link.",
          "That link left the mailbox, so reply checking returned to the mailbox.",
        );
      },
    ),
    pageTool(
      {
        name: "click",
        description:
          "Click a read-only mailbox control such as a message row, thread header, pagination control, search button, back-to-inbox button, or 'Mark as unread' to restore a message's unread state after opening it. Never click Reply, Compose, Send, Delete, Archive, or RSVP buttons.",
        ...refInput,
      },
      async (args) => {
        const ref = asNonBlank(args.ref);
        if (!ref) return ok("click needs ref.");
        if (leadsOut(ref)) {
          return ok(
            "Reply checking is read-only inside your mailbox and cannot open external links or RSVP links.",
          );
        }
        const pressed = await page.hands.clickElement(ref);
        if (!pressed.ok)
          return page.report(
            `Control ${ref} would not click: ${pressed.error}`,
          );
        return settle(
          `Clicked ${ref}.`,
          "That click navigated outside the mailbox, so reply checking went back.",
        );
      },
    ),
  ];
}
