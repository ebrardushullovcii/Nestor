import {
  parseToolArguments,
  type AgentLoopTool,
  type AgentLoopToolContext,
  type AgentLoopToolOutcome,
} from "@nestor/agent-runtime";
import {
  isVerificationMailboxUrl,
  tracePrivateToolProgress,
  verificationIsPrivate,
} from "@nestor/core/run-trace";
import { selectSendLedgerUpdate } from "../sends/send-outcome-state";
import {
  saveLateSendRequestsSafely,
  takeLateSendRequests,
} from "../sends/late-requests";
import { actionLineageFact, unresolvedSendsFact } from "../sends/send-facts";
import { auxiliaryTab } from "../tabs/helper-tabs";
import type { ApplyConversation } from "./apply-conversation";

const NO_OPEN_SENDS =
  "Send ledger: all previously listed sends now have a recorded outcome.";

/** Runs one tool, then adds what the send ledger and late site answers say since the last step. */
export async function runApplyTool(
  chat: ApplyConversation,
  tool: AgentLoopTool,
  raw: string,
  context: AgentLoopToolContext,
): Promise<AgentLoopToolOutcome> {
  const { run } = chat;
  const readsBefore = run.formObservationSeq;
  const result = await runToolPrivately(chat, tool, raw, context);
  context.signal?.throwIfAborted();
  if (result.kind !== "ok") return result;
  for (const [sendCallId, watch] of run.sendWatches)
    await saveLateSendRequestsSafely(run, sendCallId, watch);
  context.signal?.throwIfAborted();
  const update = describeSendUpdate(
    chat,
    result.content,
    run.formObservationSeq > readsBefore,
  );
  return update
    ? { ...result, content: `${result.content}\n\n${update}` }
    : result;
}

/** A step in the person's mailbox or on a code page is traced by name only. */
async function runToolPrivately(
  { run }: ApplyConversation,
  tool: AgentLoopTool,
  raw: string,
  context: AgentLoopToolContext,
) {
  const name = tool.definition.function.name;
  const tabId = () => auxiliaryTab(run, run.page)?.id ?? null;
  const privateStep =
    verificationIsPrivate() ||
    (name === "open_tab" &&
      isVerificationMailboxUrl(parseToolArguments(raw).url));
  if (privateStep) tracePrivateToolProgress(name, "start", tabId());
  try {
    const looksForCode =
      name === "open_tab" &&
      (verificationIsPrivate() ||
        [...run.sendDecisions.values()].includes("waiting"));
    return looksForCode
      ? await run.verificationLookup.open(
          parseToolArguments(raw).url,
          () => tool.execute(raw, context),
          (opened) => opened.kind === "ok" && opened.status === "failed",
        )
      : await tool.execute(raw, context);
  } finally {
    if (privateStep || verificationIsPrivate())
      tracePrivateToolProgress(name, "finish", tabId());
  }
}

function describeSendUpdate(
  chat: ApplyConversation,
  content: string,
  observedForm: boolean,
) {
  const { run } = chat;
  const send = unresolvedSendsFact(run);
  const lineage = actionLineageFact(run);
  const latestSend = send || (chat.lastSendFact ? NO_OPEN_SENDS : "");
  const sendUpdate = selectSendLedgerUpdate({
    appendOnlyHistory: run.appendOnlyHistory,
    unresolvedFact: send,
    latestSend,
    lastSendFact: chat.lastSendFact,
    observedForm,
  });
  const update = [
    ...(run.appendOnlyHistory
      ? [sendUpdate, lineage !== chat.lastLineageFact ? lineage : ""]
      : [sendUpdate, lineage]),
    ...takeLateSendRequests(run),
  ]
    .filter(Boolean)
    .flatMap((part) => part.split("\n"))
    .filter((line) => !content.includes(line))
    .join("\n");
  chat.lastSendFact = latestSend;
  chat.lastLineageFact = lineage;
  return update;
}
