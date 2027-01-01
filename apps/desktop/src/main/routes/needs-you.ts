import { sanitizeReopenUrl } from "@nestor/core/run-trace";
import { createNeedsYouCommandRunner } from "@nestor/job-finder/needs-you";
import {
  aiAccessBlocks,
  aiAccessNeedsYouBlocks,
  checkAiAccessAgain,
  onAiAccessChange,
} from "@nestor/ai-providers/access-state";
import {
  AiAccountNeedRequestSchema,
  AiAccountNeedSchema,
  NEEDS_YOU_AI_ACCOUNT_CHANNEL,
  NEEDS_YOU_RUN_CHANNEL,
  type AiAccountNeed,
  type NeedsYouCommandName,
  type NeedsYouCommandOutput,
} from "@nestor/contracts";
import type { IpcMain } from "electron";
import { shell } from "electron";
import {
  getApplicationStore,
  getSourceHandoffs,
} from "../services/job-finder/applications/application-store";
import { loadEmbeddedBrowser } from "../services/browser/load-embedded-browser";
import { getSearchService, runJobCommand } from "../services/job-commands";
import { getJobStore } from "../services/job-store";
import {
  createNeedsYouTriageRunner,
  registerNeedsYouTriageRoute,
} from "./needs-you-triage";

/**
 * Apply's service starts with the Job Finder runtime; both load on first
 * use rather than with main.
 */
async function applicationService(explicitResume = false) {
  const [{ startJobFinderRuntime, noteExplicitUserStart }, { getApplicationService }] =
    await Promise.all([
      import("../services/job-finder/startup/runtime"),
      import("../services/applications"),
    ]);
  if (explicitResume) noteExplicitUserStart();
  await startJobFinderRuntime();
  return getApplicationService();
}

const run = createNeedsYouCommandRunner(getApplicationStore, {
  retry: async (id) => {
    await runJobCommand("retry_source", { id });
  },
  open: async (id, destination) => {
    const details = getApplicationStore().needsYou.details(id);
    if (!details) return false;
    const { task, applications } = details;
    if (task.blockedUrl && destination !== "nestor") {
      const url = sanitizeReopenUrl(task.blockedUrl) ?? sanitizeReopenUrl(task.pageUrl);
      if (!url)
        throw new Error("This job link cannot be opened.");
      // This is the person's page. Use their chosen profile even when the
      // operating system's default browser is a different app.
      const { openPersonalHandoff } = await import(
        "../services/browser/companion/load-companion-relay"
      );
      if (!(await openPersonalHandoff(id, url)))
        await shell.openExternal(url);
      return true;
    }
    if (task.source) {
      // The first action after a restart can be a saved source handoff.
      // Initialize the same hosts and retry callback as a fresh search.
      await getSearchService();
      return getSourceHandoffs(await loadEmbeddedBrowser()).open(task);
    }
    const service = await applicationService();
    for (const application of applications) {
      const result =
        task.kind === "question"
          ? await service.open(application.id)
          : await service.open(application.id, id);
      if (result.opened) {
        return true;
      }
    }
    return false;
  },
  check: async (id) => {
    const service = await applicationService(true);
    return service.checkAccess(id);
  },
});

/** The screen and registered Assistant tools share this typed command runner. */
export async function runNeedsYouCommand<K extends NeedsYouCommandName>(
  name: K,
  input: unknown,
  origin: "screen" | "assistant" = "assistant",
): Promise<NeedsYouCommandOutput<K>> {
  const result = await run(name, input);
  if (name === "answer_need" && result && typeof result === "object" &&
      "queued" in result && result.queued > 0) {
    try {
      await applicationService(origin === "screen");
    } catch (error) {
      // The answer is already durable. Retrying the save would mislead the person.
      return { ...result, applyStartError: error instanceof Error ? error.message : "Could not start Apply." };
    }
    return result;
  }
  if (
    [
      "answer_need",
      "save_form_answer",
      "create_form_answer",
      "upsert_form_answer",
    ].includes(name) &&
    getApplicationStore().listApplications({ state: "queued", limit: 1 }).rows
      .length
  )
    await applicationService();
  return result;
}
/**
 * The AI accounts refusing Nestor's calls now, as Needs you shows them. A
 * retired model or missing route is a Settings > AI fix reported on the
 * paused work itself, never a Needs you step (ADR 0079).
 */
export function aiAccountNeeds(): AiAccountNeed[] {
  return aiAccessNeedsYouBlocks().map((block) =>
    AiAccountNeedSchema.parse({
      id: block.id,
      provider: block.provider,
      reason: block.reason,
      owner: block.owner,
      providerMessage: block.providerMessage,
      actionUrl: block.actionUrl,
      since: block.since,
    }),
  );
}

async function runAiAccountNeed(request: unknown) {
  const parsed = AiAccountNeedRequestSchema.parse(request);
  if (parsed.action === "list") return aiAccountNeeds();
  if (parsed.action === "check") return checkAiAccessAgain();
  const link = aiAccessBlocks().find(
    (block) => block.id === parsed.id,
  )?.actionUrl;
  if (!link) return false;
  const url = new URL(link);
  if (!["https:", "http:"].includes(url.protocol)) return false;
  await shell.openExternal(url.href);
  return true;
}

/**
 * Needs you, its count and Home read the AI account item again when the
 * account starts or stops refusing calls. The change touches no job stage,
 * so it goes out under its own cause: the store drops a stage-less
 * application change, and screens then kept a closed refusal (or missed a
 * new one) until the person navigated away and back.
 */
let announcingAiAccess: (() => void) | null = null;
function announceAiAccessChanges(): void {
  announcingAiAccess ??= onAiAccessChange(() => {
    getJobStore().notify({
      cause: "ai_account",
      stages: [],
      ids: [],
      searchId: null,
    });
  });
}

export function registerNeedsYouRoutes(ipcMain: IpcMain): void {
  announceAiAccessChanges();
  registerNeedsYouTriageRoute(
    ipcMain,
    createNeedsYouTriageRunner({
      store: getApplicationStore,
      startApplying: applicationService,
    }),
  );
  ipcMain.handle(NEEDS_YOU_AI_ACCOUNT_CHANNEL, (event, request: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame)
      throw new Error("Not allowed.");
    return runAiAccountNeed(request);
  });
  ipcMain.handle(NEEDS_YOU_RUN_CHANNEL, (event, request: unknown) => {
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
    return runNeedsYouCommand(
      request.name as NeedsYouCommandName,
      request.input,
      "screen",
    );
  });
}
