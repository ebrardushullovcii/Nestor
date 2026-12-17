import {
  NEEDS_YOU_COMMANDS,
  type NeedsYouCommandName,
  type NeedsYouCommandInput,
  type NeedsYouCommandOutput,
  type NeedsYouCommandOutputs,
} from "@nestor/contracts";
import { assistantCommandTools } from "./command-tools";
import { savedAnswerFacts, waitingQuestionFacts } from "./answer-facts";
import { assistantNeedsYouWorkload } from "./needs-you-workload";
import { suggestNeedAnswersTool } from "./tools/suggest-need-answers";
import { plural } from "./tools/format";
import type { AssistantToolContext, AssistantToolDefinition } from "./tool-kit";
import { followApplications } from "./run-watch";

async function answerChange<
  T extends {
    undoId: number | null;
    undoCount: number;
    answerChanges: NeedsYouCommandOutput<"save_form_answer">["answerChanges"];
  },
>(value: T, summary: string, { session }: AssistantToolContext) {
  if (!value.undoId) return { summary, data: value };
  const { part } = await session.recordChange({
    target: "app_command",
    targetId: String(value.undoId),
    summary,
    undoCommand: {
      name: "undo_form_answer_change",
      input: { undoId: value.undoId },
      expectedCount: value.undoCount,
    },
    entries: value.answerChanges.map((change) => ({
      path: ["savedAnswers", `#id:${change.id}`, "answer"],
      kind: "set",
      before: change.before ?? "Not saved",
      after: change.after ?? "Forgotten",
      index: null,
      label: change.prompt.slice(0, 200),
    })),
  });
  return { summary, data: value, parts: [part] };
}

export type RunNeedsYouCommand = <K extends NeedsYouCommandName>(
  name: K,
  input: NeedsYouCommandInput<K>,
) => Promise<NeedsYouCommandOutput<K>>;

/** Expose the row commands in chat and record undo receipts for answer changes. */
export function needsYouCommandTools(run: RunNeedsYouCommand) {
  const tools = assistantCommandTools<
    typeof NEEDS_YOU_COMMANDS,
    NeedsYouCommandOutputs
  >(NEEDS_YOU_COMMANDS, run, {
    group: "workspace",
    replaces: {
      answer_need: ["resolve_needs_you", "answer_application_question"],
    },
    results: {
      needs_you_counts: (counts) => {
        const { workload, aiAccountSteps, summary } =
          assistantNeedsYouWorkload(counts);
        return {
          summary: `Needs you: ${summary}.`,
          data: { ...counts, workload, aiAccountSteps },
        };
      },
      list_needs_you: (page) => {
        const { counts } = page;
        const { workload, aiAccountSteps, summary } =
          assistantNeedsYouWorkload(counts);
        const cards = workload.cards
          ? `${plural(workload.cards, "card")} for ${plural(workload.activeTasks, "active question or browser step", "active questions or browser steps")}. `
          : "";
        const actions = workload.applicationActions
          ? `${plural(workload.applicationActions, "ready or uncertain application")}. `
          : "";
        // Per-kind totals answer "any sign-in/CAPTCHA/browser step?" from one
        // read, so a kind question needs no further filtered calls.
        const byKind = `${plural(counts.question, "question")}, ${counts.sign_in} sign-in, ${counts.captcha} CAPTCHA, ${counts.mfa} MFA and ${plural(counts.other, "other page step")} (per-kind totals include parked)`;
        return {
          summary:
            `Across Needs you: ${summary}. ${cards}${actions}${workload.parked} parked. Matching questions and browser steps including parked: ${page.total}${page.totalCapped ? "+" : ""}. Totals by kind ${byKind}.` +
            (workload.total === 0 && workload.parked === 0
              ? " Nothing is waiting on the person: no question, browser step (sign-in, CAPTCHA, MFA or other page step) or application is open in Needs you."
              : ""),
          data: { ...page, workload, aiAccountSteps },
        };
      },
      get_need: (value, { id }) => ({
        summary: value
          ? "Read the Needs you item."
          : `No open Needs you item has id ${id}. It was resolved, removed or never existed; list_needs_you shows what is open.`,
        data: value,
      }),
      read_need_questions: (rows, _input, { session }) =>
        waitingQuestionFacts(rows, session.handles, session.readPageChars),
      list_form_answers: (page, _input, { session }) =>
        savedAnswerFacts(page, session.handles, session.readPageChars),
      answer_need: (value, input, context) => {
        // Say what memory now holds, so a reply never claims "remembered"
        // for a one-time answer or misses that it was kept.
        const remembered = (value.answerChanges ?? []).filter(
          (change) => change.after !== null,
        );
        const memory = !value.resolved
          ? ""
          : remembered.length
            ? ` Remembered for future forms: ${remembered
                .map((change) => `"${change.prompt.slice(0, 120)}"`)
                .join(", ")}.`
            : input.remember
              ? " No saved answer for future forms changed."
              : " Used for the waiting applications only; not remembered for future forms.";
        return answerChange(
          value,
          (!value.resolved
            ? "That question was already answered or is no longer needed."
            : value.applyStartError
              ? `Answer saved. Apply could not start. ${value.applyStartError}`
              : value.queued
                ? `Answer saved. Queued ${value.queued} for Apply.`
                : "Answer saved. No applications queued. Check remaining steps before reporting progress.") +
            memory,
          context,
        );
      },
      create_form_answer: (value, _input, context) =>
        answerChange(
          value,
          `Saved the answer to ${value.prompt} for future forms.`,
          context,
        ),
      upsert_form_answer: (value, _input, context) =>
        answerChange(
          value,
          `Saved the answer to ${value.prompt} for future forms.`,
          context,
        ),
      save_form_answer: (value, _input, context) =>
        answerChange(
          value,
          value.saved
            ? "Updated the saved answer for future forms."
            : "That saved answer no longer exists.",
          context,
        ),
      check_need: async (complete, { id }, { session }) => {
        const need = complete ? null : await run("get_need", { id });
        const states = need?.applications.map(({ state }) => state) ?? [];
        // Apply reads each page in the background. This conversation follows
        // exactly the applications whose check is pending or under way and
        // continues with what Apply records when that run ends. The person
        // started those applications, so the chat only follows them: stopping
        // or deleting the chat never stops the application.
        const following = (need?.applications ?? []).filter(
          (application) =>
            application.checkPending ||
            application.state === "queued" ||
            application.state === "running",
        );
        for (const application of following)
          await session.watchRun(
            {
              kind: "apply_run",
              id: String(application.id),
              jobIds: [String(application.jobId)],
            },
            `Apply's page check for Needs you step ${id} (${application.title} at ${application.company}), which the person asked for`,
            { follow: true },
          );
        const followUp = following.length
          ? " Apply reports the page result in this chat when the check ends; until then the step is not done."
          : "";
        const status = complete
          ? "resolved"
          : !need
            ? "no_longer_open"
            : states.includes("running")
              ? "checking"
              : need.checkPending || states.includes("queued")
                ? "queued"
                : states.includes("failed")
                  ? "failed"
                  : "open";
        const messages = {
          resolved:
            "The browser step is resolved. Check the application for its next state.",
          no_longer_open:
            "This step is no longer open. Check the application for its current state.",
          checking:
            "Apply is checking the page. No further action is needed while it checks.",
          queued:
            "Apply has queued the page check. The person can leave the page open and continue other work.",
          failed:
            "Apply could not check the page. Inspect the application error before offering a retry.",
          open: "The step remains open. Inspect the current page and application before asking for anything else.",
        };
        return {
          summary: messages[status] + followUp,
          data: {
            complete,
            status,
            applications: need?.applications ?? [],
            following: following.map((application) => application.id),
          },
        };
      },
      open_need: (value) => ({
        summary: value
          ? "Opened the browser."
          : "This application tab is unavailable.",
        data: value,
      }),
      retry_need: (value) => ({
        summary: value
          ? "Retrying the site. Its Needs you item stays until the site is readable."
          : "That site sign-in item is no longer waiting.",
        data: value,
      }),
      forget_form_answers: (value, _input, context) =>
        answerChange(
          value,
          `Forgot ${value.forgotten} saved answers.`,
          context,
        ),
      list_employer_answers: ({ rows }) => {
        const withdrawn = rows.filter((row) => row.use === "withdrawn").length;
        return {
          summary: `${plural(rows.length - withdrawn, "answer")} kept for one employer that later forms may use${withdrawn ? `, ${withdrawn} withdrawn (no form uses them)` : ""}. Each row lists the roles it was given for and what each was sent, other roles whose form record names it, and the person's changes in order. These are not in list_form_answers.`,
          data: { rows },
        };
      },
      change_employer_answer: async (value, input, { session }) => {
        if (!value.changed || !value.undoId)
          return {
            summary: "Nothing changed: the answer already reads that way.",
            data: value,
          };
        const row = (
          await run("list_employer_answers", { text: "", employer: "" })
        ).rows.find((entry) => entry.taskId === input.taskId);
        const after = row?.changes.at(-1);
        const before = row?.changes.at(-2) ?? {
          answer: row?.originalAnswer ?? "",
          use: row?.originalUse ?? "employer",
        };
        const describe = (state: { answer: string; use: string }) =>
          state.use === "withdrawn"
            ? `${state.answer} (withdrawn)`
            : `${state.answer} (${state.use === "employer" ? "every role at the employer" : "only its roles"})`;
        const summary =
          input.use === "withdrawn"
            ? "Withdrew the answer from later forms. Sent applications keep the answer they went with."
            : "Changed the answer for later forms. Sent applications keep the answer they went with.";
        const { part } = await session.recordChange({
          target: "app_command",
          targetId: String(value.undoId),
          summary,
          undoCommand: {
            name: "undo_employer_answer_change",
            input: { undoId: value.undoId },
            expectedCount: 2,
          },
          entries: [
            {
              path: ["employerAnswers", `#id:${input.taskId}`, "answer"],
              kind: "set",
              before: describe(before),
              after: after ? describe(after) : "Changed",
              index: null,
              label: (row?.prompt ?? "Answer kept for one employer").slice(
                0,
                200,
              ),
            },
          ],
        });
        return { summary, data: value, parts: [part] };
      },
      undo_employer_answer_change: (value) => ({
        summary: value.changed
          ? `Restored the answer for later forms.${value.skipped ? " Later edits were kept." : ""} Sent applications were never changed.`
          : "Nothing to undo: it changed since.",
        data: value,
      }),
      undo_form_answer_change: (value) => ({
        summary: `Restored ${value.changed} saved answers for future forms.${value.skipped ? " Later edits were kept." : ""} Answers already used in applications were kept.`,
        data: value,
      }),
    },
  });
  return [
    ...tools.map((tool) =>
      tool.name === "answer_need"
        ? followAnsweredApplications(tool, run)
        : tool,
    ),
    suggestNeedAnswersTool(run),
  ];
}

/**
 * An answer given in the chat continues the applications waiting on it, and
 * the chat follows them on (ADR 0037): the next step only the person can
 * take, or the site's receipt, comes back here without being asked for.
 * The person may have started them elsewhere, so the chat only follows:
 * Stop never cancels them.
 */
function followAnsweredApplications(
  tool: AssistantToolDefinition,
  run: RunNeedsYouCommand,
): AssistantToolDefinition {
  return {
    ...tool,
    async execute(input, context) {
      const id = (input as { id?: unknown }).id;
      const waiting =
        typeof id === "number"
          ? ((await run("get_need", { id }).catch(() => null))?.applications ??
            [])
          : [];
      const result = await tool.execute(input, context);
      const data = result.data as { queued?: number } | undefined;
      if (!data?.queued || waiting.length === 0) return result;
      const rows = [];
      for (const application of waiting) {
        const details = await context.ports
          .readCommand("get_application_details", { id: application.id })
          .catch(() => null);
        if (details) rows.push(details.application);
      }
      const followed = await followApplications(
        rows,
        context.session,
        "The application the person's answer continued",
        { follow: true },
      );
      if (!followed.length) return result;
      return {
        ...result,
        summary: `${result.summary} This chat continues when ${followed.length === 1 ? "it is sent, fails or needs" : "they are sent, fail or need"} the person again.`,
      };
    },
  };
}
