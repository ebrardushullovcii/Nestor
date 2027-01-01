import type { AgentLoopToolOutcome } from "@nestor/agent-runtime";
import {
  rememberVerificationSecret,
  wasObservedInPrivateMailbox,
} from "@nestor/core/run-trace";
import { describeObservation } from "../apply/page/page-changes";
import type { ApplyFormObservation, ApplyPageHands } from "../apply/types";
import { typeAndCheck } from "./text-retention";
import { ok } from "./tool-kit";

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

/** The page a run works on: how to read it, and what the model last saw. */
export class OpenPage {
  readonly state: PageToolsState = { observation: null, visitedUrls: [] };

  constructor(
    readonly hands: ApplyPageHands,
    private readonly policy: PageToolPolicy,
  ) {}

  describe = (page: ApplyFormObservation): string =>
    (this.policy.describe ?? describeObservation)(page);

  describeFull = (page: ApplyFormObservation): string =>
    (this.policy.describeFull ?? this.describe)(page);

  describeScroll = (page: ApplyFormObservation): string =>
    (this.policy.describeScroll ?? this.describe)(page);

  remember = (page: ApplyFormObservation): ApplyFormObservation => {
    this.state.observation = page;
    if (page.url && !this.state.visitedUrls.includes(page.url)) {
      this.state.visitedUrls.push(page.url);
    }
    return page;
  };

  observe = async (): Promise<ApplyFormObservation> =>
    this.remember(await this.hands.observe());

  /** What went wrong, followed by the page as it is now. */
  async reportFailure(lead: string, describe = this.describe) {
    return ok(`${lead}\n\nThe page now:\n\n${describe(await this.observe())}`);
  }

  typeField = async (ref: string, text: string) => {
    const before = this.state.observation ?? (await this.observe());
    const control = before.controls.find((entry) => entry.ref === ref);
    if (
      control?.credentialRole === "one_time_code" ||
      wasObservedInPrivateMailbox(text)
    )
      rememberVerificationSecret(text);
    return typeAndCheck(this.hands, before, this.observe, ref, text);
  };

  /**
   * After anything that may have moved the page: bring in a tab it opened
   * and show the model where it is now.
   */
  async settle(lead: string): Promise<AgentLoopToolOutcome> {
    let page = await this.observe();
    const notes = [lead];
    const newest = page.openedTabs[page.openedTabs.length - 1];
    if (!page.accountWindow && newest && this.hands.adoptOpenedTab) {
      const adopted = await this.hands.adoptOpenedTab(newest.index);
      page = await this.observe();
      notes.push(
        adopted.ok
          ? `That opened ${adopted.url} in a new tab; this link was followed in the current working tab. Use open_tab for an auxiliary page that must stay separate, such as Gmail.`
          : `That tried to open a new tab, which could not be brought here: ${adopted.error}`,
      );
    }
    return ok(
      `${notes.join(" ")}\n\nThe page now:\n\n${this.describe(page)}`,
      true,
    );
  }
}
