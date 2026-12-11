import { createNeedsYouCommandRunner } from "@nestor/job-finder/needs-you";
import {
  aiAccessBlocks,
  aiAccessNeedsYouBlocks,
  checkAiAccessAgain,
  onAiAccessChange,
} from "@nestor/ai-providers";
import {
  AiAccountNeedRequestSchema,
  AiAccountNeedSchema,
  NEEDS_YOU_AI_ACCOUNT_CHANNEL,
  NEEDS_YOU_RUN_CHANNEL,
  type AiAccountNeed,
  type NeedsYouCommandName,
  type NeedsYouCommandOutput,
  type NeedsYouTask,
} from "@nestor/contracts";
import type { IpcMain } from "electron";
import { shell } from "electron";
import { getApplicationStore } from "../services/job-finder/application-store";
import { loadEmbeddedBrowser } from "../services/browser/load-embedded-browser";
import { runJobCommand } from "../services/job-commands";
import { getJobStore } from "../services/job-store";
import { createSourceHandoffs } from "../services/job-finder/source-handoffs";
import { registerServiceStopper } from "../services/service-stoppers";
import {
  createNeedsYouTriageRunner,
  registerNeedsYouTriageRoute,
} from "./needs-you-triage";

let sourceHandoffs: Promise<ReturnType<typeof createSourceHandoffs>> | null =
  null;
async function openSource(task: NeedsYouTask) {
  sourceHandoffs ??= (async () => {
    const handoffs = createSourceHandoffs({
      browser: await loadEmbeddedBrowser(),
      task: (id) => getApplicationStore().needsYou.details(id)?.task ?? null,
    });
    registerServiceStopper(getJobStore().onChange(handoffs.reconcile));
    return handoffs;
  })().catch((error) => {
    sourceHandoffs = null;
    throw error;
  });
  return (await sourceHandoffs).open(task);
}

/**
 * Apply's service starts with the Job Finder runtime; both load on first
 * use rather than with main.
 */
async function applicationService() {
  const [{ startJobFinderRuntime }, { getApplicationService }] =
    await Promise.all([
      import("../services/job-finder/runtime"),
      import("../services/applications"),
    ]);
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
      const url = new URL(task.blockedUrl);
      if (!["https:", "http:"].includes(url.protocol))
        throw new Error("This job link cannot be opened.");
      // Open the posting's apply link, independent of the retained Nestor tab.
      await shell.openExternal(url.href);
      return true;
    }
    if (task.source) {
      return openSource(task);
    }
    const service = await applicationService();
    for (const application of applications) {
      if ((await service.open(application.id)).opened) {
        return true;
      }
    }
    return false;
  },
  check: async (id) => {
    return (await applicationService()).checkAccess(id);
  },
});

/** The screen and registered Assistant tools share this typed command runner. */
export async function runNeedsYouCommand<K extends NeedsYouCommandName>(
  name: K,
  input: unknown,
): Promise<NeedsYouCommandOutput<K>> {
  const result = await run(name, input);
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
    );
  });
}
