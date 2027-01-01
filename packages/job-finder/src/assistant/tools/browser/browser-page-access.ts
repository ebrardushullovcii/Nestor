import { NonEmptyStringSchema } from "@nestor/contracts";
import type { AssistantBrowserLease } from "../../assistant-browser-port";
import {
  AssistantToolError,
  type AssistantToolContext,
} from "../../turns/tool-kit";

export const Id = NonEmptyStringSchema.max(200);

export async function leaseFor(
  context: AssistantToolContext,
): Promise<AssistantBrowserLease> {
  if (!context.ports.browser) {
    throw new AssistantToolError(
      "refused",
      "The browser is not available here.",
    );
  }
  const lease = await context.session.browserLease();
  if (lease.revoked.aborted) {
    throw new AssistantToolError(
      "refused",
      "The person took this tab back. Ask before working in the browser again.",
    );
  }
  return lease;
}

/**
 * The page's text with its links spelled out. Visible text alone has no
 * addresses, so a job list read from it has nothing to tell its jobs apart
 * by and every posting was dropped.
 */
export async function readPageTextWithLinks(
  lease: AssistantBrowserLease,
): Promise<string> {
  const [text, page] = await Promise.all([
    lease.hands.readText(),
    Promise.resolve()
      .then(() => lease.hands.readPage())
      .catch(() => null),
  ]);
  const links = (page?.links ?? [])
    .filter((link) => /^https?:/iu.test(link.href) && link.label.trim())
    .map((link) => `${link.label.trim()} -> ${link.href}`);
  return links.length > 0
    ? `${text}\n\nLinks on this page (text -> address):\n${links.join("\n")}`
    : text;
}
