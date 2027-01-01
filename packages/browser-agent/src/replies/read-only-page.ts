import type { AgentLoopTool } from "@nestor/agent-runtime";
import { typeAndCheck } from "../page-tools/text-retention";
import {
  asNonBlank,
  ok,
  ONE_ELEMENT,
  pageTool,
  SCROLL_DIRECTION,
  scrollDirection,
  waitMilliseconds,
} from "../page-tools/tool-kit";
import type { ApplyFormObservation, ApplyPageHands } from "../page/page-types";

/**
 * A signed-in page the model may look through but not change: the person's
 * mailbox, or their application history on a job site.
 */
export class ReadOnlyPage {
  /** The page as the model last saw it. */
  latest: ApplyFormObservation | null = null;

  constructor(
    readonly hands: ApplyPageHands,
    private readonly rules: {
      describe: (page: ApplyFormObservation) => string;
      onPage: (page: ApplyFormObservation) => void;
      /** What the model is told when it picks a password or code field. */
      credentialRefusal: string;
    },
  ) {}

  observe = async (): Promise<ApplyFormObservation> => {
    const page = await this.hands.observe();
    this.latest = page;
    this.rules.onPage(page);
    return page;
  };

  describe = (page: ApplyFormObservation) => this.rules.describe(page);

  /** What happened, followed by the page as it is now. */
  async report(lead: string, progress = false) {
    return ok(this.withPage(lead, await this.observe()), progress);
  }

  withPage(lead: string, page: ApplyFormObservation): string {
    return `${lead}\n\nThe page now:\n\n${this.describe(page)}`;
  }

  linkTarget(ref: string) {
    return this.latest?.links.find((entry) => entry.ref === ref);
  }

  /** The refusal when this field takes a password or a code, else null. */
  async credentialRefusal(ref: string): Promise<string | null> {
    const page = this.latest ?? (await this.observe());
    const role = page.controls.find(
      (entry) => entry.ref === ref,
    )?.credentialRole;
    return role === "password" || role === "one_time_code"
      ? this.rules.credentialRefusal
      : null;
  }

  async typeSearch(ref: string, text: string) {
    const refusal = await this.credentialRefusal(ref);
    if (refusal) return { ok: false, content: refusal };
    return typeAndCheck(this.hands, this.latest!, this.observe, ref, text);
  }
}

export function lookingTools(
  page: ReadOnlyPage,
  text: { observe: string; readText: string },
  onText?: (text: string) => void,
): AgentLoopTool[] {
  return [
    pageTool({ name: "observe", description: text.observe }, async () =>
      ok(page.describe(await page.observe())),
    ),
    pageTool(
      {
        name: "read_text",
        description: text.readText,
        properties: ONE_ELEMENT,
      },
      async (args) => {
        const read = await page.hands.readText(
          asNonBlank(args.ref) ?? undefined,
        );
        if (read) onText?.(read);
        return ok(read || "That has no text.");
      },
    ),
  ];
}

export function typeTool(
  page: ReadOnlyPage,
  description: string,
): AgentLoopTool {
  return pageTool(
    {
      name: "type",
      description,
      properties: { ref: { type: "string" }, text: { type: "string" } },
      required: ["ref", "text"],
    },
    async (args) => {
      const ref = asNonBlank(args.ref);
      const text = typeof args.text === "string" ? args.text : null;
      if (!ref || text === null) return ok("type needs ref and text.");
      const written = await page.typeSearch(ref, text);
      if (!written.ok) return ok(written.content);
      return ok(
        `${written.content} The page now:\n\n${page.describe(page.latest!)}`,
        true,
      );
    },
  );
}

export function movingTools(
  page: ReadOnlyPage,
  text: { scroll: string; wait: string; goBack: string },
): AgentLoopTool[] {
  return [
    pageTool(
      {
        name: "scroll",
        description: text.scroll,
        properties: SCROLL_DIRECTION,
        required: ["direction"],
      },
      async (args) => {
        const direction = scrollDirection(args);
        await page.hands.scroll(direction);
        return page.report(`Scrolled ${direction}.`);
      },
    ),
    {
      ...pageTool(
        {
          name: "wait",
          description: text.wait,
          properties: { milliseconds: { type: "number" } },
        },
        async (args) => {
          const milliseconds = waitMilliseconds(args);
          await page.hands.wait(milliseconds);
          return page.report(`Waited ${Math.round(milliseconds)}ms.`);
        },
      ),
      isWait: true,
    },
    pageTool({ name: "go_back", description: text.goBack }, async () => {
      const back = await page.hands.goBack();
      return back.ok
        ? page.report("Went back.", true)
        : page.report(`Could not go back: ${back.error}`);
    }),
  ];
}
