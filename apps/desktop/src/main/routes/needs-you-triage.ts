import {
  NEEDS_YOU_TRIAGE_CHANNEL,
  NEEDS_YOU_TRIAGE_COMMANDS,
  type NeedsYouTriageCommandName,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { IpcMain } from "electron";

type Handlers = {
  [K in NeedsYouTriageCommandName]: (
    store: ApplicationStore["needsYou"],
    input: unknown,
  ) => NeedsYouTriageCommandOutput<K>;
};
const handlers: Handlers = {
  needs_you_triage: (store, input) => {
    NEEDS_YOU_TRIAGE_COMMANDS.needs_you_triage.input.parse(input ?? {});
    return store.triage();
  },
  answer_needs_you_group: (store, input) =>
    store.answerGroup(
      NEEDS_YOU_TRIAGE_COMMANDS.answer_needs_you_group.input.parse(input),
    ),
  skip_needs_you: (store, input) =>
    store.skip(NEEDS_YOU_TRIAGE_COMMANDS.skip_needs_you.input.parse(input)),
  park_needs_you: (store, input) =>
    store.park(NEEDS_YOU_TRIAGE_COMMANDS.park_needs_you.input.parse(input)),
  archive_closed_needs_you: (store, input) =>
    store.archiveClosed(
      NEEDS_YOU_TRIAGE_COMMANDS.archive_closed_needs_you.input.parse(input),
    ),
  promote_form_answers: (store, input) =>
    store.promoteAnswers(
      NEEDS_YOU_TRIAGE_COMMANDS.promote_form_answers.input.parse(input),
    ),
  undo_needs_you_bulk: (store, input) =>
    store.undoBulk(
      NEEDS_YOU_TRIAGE_COMMANDS.undo_needs_you_bulk.input.parse(input),
    ),
};

/** Commands that can put applications back in the queue. */
const QUEUEING: ReadonlySet<NeedsYouTriageCommandName> = new Set([
  "answer_needs_you_group",
  "promote_form_answers",
  "undo_needs_you_bulk",
]);

/**
 * The Needs you workbench's typed commands: validated in and out, run on the
 * application store, and the apply runner started when an answer queued work.
 */
export function createNeedsYouTriageRunner(deps: {
  store: () => ApplicationStore;
  startApplying: () => Promise<unknown>;
}) {
  return async function run<K extends NeedsYouTriageCommandName>(
    name: K,
    input: unknown,
  ): Promise<NeedsYouTriageCommandOutput<K>> {
    if (!Object.hasOwn(NEEDS_YOU_TRIAGE_COMMANDS, name))
      throw new Error("Unknown Needs you command.");
    const store = deps.store();
    const output = NEEDS_YOU_TRIAGE_COMMANDS[name].output.parse(
      handlers[name](store.needsYou, input),
    ) as NeedsYouTriageCommandOutput<K>;
    if (
      QUEUEING.has(name) &&
      store.listApplications({ state: "queued", limit: 1 }).rows.length
    )
      await deps.startApplying();
    return output;
  };
}

export function registerNeedsYouTriageRoute(
  ipcMain: IpcMain,
  run: ReturnType<typeof createNeedsYouTriageRunner>,
): void {
  ipcMain.handle(NEEDS_YOU_TRIAGE_CHANNEL, (event, request: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Not allowed.");
    if (
      !request ||
      typeof request !== "object" ||
      !("name" in request) ||
      typeof request.name !== "string" ||
      !("input" in request)
    )
      throw new Error("Invalid Needs you command.");
    return run(request.name as NeedsYouTriageCommandName, request.input);
  });
}
