import { describeBrowserError, type ApplyWriteResult } from "@nestor/contracts";
import {
  formatBoundedPickerInspection,
  type BoundedPickerInspectionView,
} from "../../page/picker-options";
import { questionPrompt } from "../form-state/question-text";
import type { ApplyProposal } from "../types";
import {
  pickerRunOptions,
  refused,
  type ActionStep,
  type ApplyExecutionOutcome,
  type ApplyExecutorDeps,
  type OpenSendPress,
} from "./execution";
import { writeControl } from "./write-control";
import { writeFacts } from "./write-facts";
import type { ApplyFormControl } from "../../page/page-types";

type Proposal<Tool extends ApplyProposal["tool"]> = Extract<
  ApplyProposal,
  { tool: Tool }
>;

/** Execute the model's call and return the browser result, in every apply mode. */
export async function executeApplyProposal(
  proposal: ApplyProposal,
  deps: ApplyExecutorDeps,
): Promise<ApplyExecutionOutcome> {
  const { config, seenObservation } = deps;
  config.signal?.throwIfAborted();
  if (proposal.tool === "finish") return finished(proposal);
  const canReuse =
    deps.reuseSeenObservation &&
    proposal.tool !== "observe" &&
    proposal.tool !== "read_text" &&
    proposal.tool !== "submit_application";
  const observation =
    (canReuse && seenObservation) || (await config.hands.observe());
  const step: ActionStep = {
    deps,
    config,
    observation,
    at: deps.now().toISOString(),
  };
  const control =
    "ref" in proposal
      ? (observation.controls.find((c) => c.ref === proposal.ref) ??
        seenObservation?.controls.find((c) => c.ref === proposal.ref))
      : undefined;
  switch (proposal.tool) {
    case "observe":
      return { kind: "observed", observation };
    case "inspect_pickers":
      return inspectPickers(step, proposal);
    case "read_text":
      return {
        kind: "read",
        text: await config.hands.readText(proposal.ref),
        observation,
      };
    case "submit_application":
      return readyToSend(step, proposal);
    case "type":
    case "select":
    case "set_checkbox":
    case "upload":
      return writeControl(step, proposal, control);
    default:
      return moveOnPage(step, proposal, control);
  }
}

function finished(proposal: Proposal<"finish">): ApplyExecutionOutcome {
  return {
    kind: "finished",
    reason: proposal.reason,
    stuck: proposal.stuck === true,
    needsPerson: proposal.needsPerson === true,
    applicationClosed: proposal.applicationClosed === true,
    ...(proposal.duplicateOfApplication
      ? { duplicateOfApplication: proposal.duplicateOfApplication }
      : {}),
    forPerson: proposal.forPerson ?? [],
  };
}

function readyToSend(
  { observation }: ActionStep,
  { ref }: Proposal<"submit_application">,
): ApplyExecutionOutcome {
  const element = [
    ...observation.actions,
    ...observation.clickables,
    ...observation.links,
    ...observation.controls,
  ].find((entry) => entry.ref === ref);
  return {
    kind: "ready_to_send",
    finalActionRef: ref,
    finalActionLabel: element?.label ?? ref,
    observation,
  };
}

type InspectedPicker =
  | ({ ref: string; label: string } & BoundedPickerInspectionView)
  | { ref: string; label?: string; error: string };

async function inspectPickers(
  step: ActionStep,
  proposal: Proposal<"inspect_pickers">,
): Promise<ApplyExecutionOutcome> {
  const { config, deps, observation } = step;
  if (!config.hands.inspectPicker) {
    return refused(
      step,
      "Picker inspection is unavailable in this browser session.",
    );
  }
  const pickers: InspectedPicker[] = [];
  let inspectedAny = false;
  for (const ref of new Set(proposal.refs)) {
    config.signal?.throwIfAborted();
    const control = observation.controls.find((c) => c.ref === ref);
    if (control) {
      inspectedAny = true;
      const query = proposal.query?.trim() || undefined;
      pickers.push(await inspectPicker(step, control, query));
    } else {
      pickers.push({ ref, error: "Stale or missing control; observe again." });
    }
    deps.onProgress?.();
  }
  return {
    kind: "read",
    text: JSON.stringify({ pickers }),
    observation: inspectedAny ? await config.hands.observe() : observation,
  };
}

async function inspectPicker(
  step: ActionStep,
  control: ApplyFormControl,
  query: string | undefined,
): Promise<InspectedPicker> {
  const { config, deps } = step;
  const { ref } = control;
  const label = questionPrompt(control);
  const options = { ...(query ? { query } : {}), ...pickerRunOptions(step) };
  try {
    const inspected = Object.keys(options).length
      ? await config.hands.inspectPicker!(ref, options)
      : await config.hands.inspectPicker!(ref);
    return {
      ref,
      label,
      ...formatBoundedPickerInspection(inspected, {
        query: query || control.value.trim() || undefined,
        storeContextPart: deps.storeContextPart,
      }),
    };
  } catch (error) {
    config.signal?.throwIfAborted();
    return {
      ref,
      label,
      error: describeBrowserError(error, "The picker could not be inspected."),
    };
  }
}

type MoveProposal = Proposal<
  "wait" | "scroll" | "click" | "follow_link" | "navigate" | "go_back"
>;

/** Presses, links, page changes, scrolling and waiting. */
async function moveOnPage(
  step: ActionStep,
  proposal: MoveProposal,
  control: ApplyFormControl | undefined,
): Promise<ApplyExecutionOutcome> {
  const { hands } = step.config;
  let pressed: PressRecord = { note: "", more: {} };
  if (proposal.tool === "wait") await hands.wait(proposal.milliseconds);
  else if (proposal.tool === "scroll") await hands.scroll(proposal.direction);
  else {
    const sendCallId =
      proposal.tool === "click"
        ? step.deps.openSendForClick?.(step.observation, proposal.ref)
        : undefined;
    const result = await go(step, proposal, sendCallId);
    pressed = describePress(step, proposal, control, result, sendCallId);
    if (!result.ok) {
      return refused(step, result.error + pressed.note, {
        observation: await hands.observe(),
        ...pressed.more,
      });
    }
  }
  const { after, tabNote } = await observeNewestTab(step);
  return {
    kind: "moved",
    note: `Completed ${proposal.tool}.${tabNote}${pressed.note}`,
    observation: after,
    progress: step.observation.signature !== after.signature,
    ...pressed.more,
  };
}

type GoProposal = Exclude<MoveProposal, { tool: "wait" | "scroll" }>;

function go(
  { config: { hands } }: ActionStep,
  proposal: GoProposal,
  sendCallId: string | undefined,
) {
  switch (proposal.tool) {
    case "click":
      return sendCallId
        ? hands.clickElement(proposal.ref, { applicationSend: true })
        : hands.clickElement(proposal.ref);
    case "follow_link":
      return hands.followLink(proposal.ref);
    case "navigate":
      return proposal.fresh
        ? hands.navigate(proposal.url, { fresh: true })
        : hands.navigate(proposal.url);
    default:
      return hands.goBack();
  }
}

interface PressRecord {
  note: string;
  more: {
    clickFacts?: NonNullable<ApplyWriteResult["clickFacts"]>;
    openSendPress?: OpenSendPress;
  };
}

function describePress(
  { deps }: ActionStep,
  proposal: GoProposal,
  control: ApplyFormControl | undefined,
  result: Awaited<ReturnType<typeof go>>,
  sendCallId: string | undefined,
): PressRecord {
  let note = "";
  if (proposal.tool === "click") {
    const written = result as ApplyWriteResult;
    const facts = writeFacts(written, undefined, undefined, false, {
      query: control?.value,
      storeContextPart: deps.storeContextPart,
    });
    note = ` Result: ${written.ok ? written.observedValue : written.error}.${facts}`;
  }
  const clickFacts = "clickFacts" in result ? result.clickFacts : undefined;
  if (clickFacts) {
    note += ` Press facts (requestsAfterClick lists only requests the harness observed): ${JSON.stringify(clickFacts)}.`;
  }
  return {
    note,
    more: {
      ...(clickFacts ? { clickFacts } : {}),
      ...(sendCallId
        ? {
            openSendPress: {
              sendCallId,
              requests: clickFacts?.requestsAfterClick ?? [],
            },
          }
        : {}),
    },
  };
}

/** Reads the page, moving into a tab the action just opened. */
async function observeNewestTab({ config: { hands } }: ActionStep) {
  const after = await hands.observe();
  const newest = after.openedTabs.at(-1);
  if (after.accountWindow || !newest || !hands.adoptOpenedTab) {
    return { after, tabNote: "" };
  }
  const adopted = await hands.adoptOpenedTab(newest.index);
  const inTab = await hands.observe();
  const tabNote = !adopted.ok
    ? ` Tab adoption failed: ${adopted.error}.`
    : inTab.accountWindow
      ? ` Opened window kept with its application: ${adopted.url}.`
      : ` Opened tab adopted: ${adopted.url}.`;
  return { after: inTab, tabNote };
}
