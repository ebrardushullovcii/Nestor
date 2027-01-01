import { describeFailure } from "../shared/notices/describe-failure";
import { useCallback, useEffect, useRef, useState } from "react";

import { type DesktopBrowserState } from "@nestor/contracts";

import { useBrowserApplicationCheck } from "./browser-peek-application";

import type { BrowserCommand, BrowserTab } from "./browser-peek-state";

import type { WorkItem } from "../shared/notices/work-through";

export function useBrowserHandoffStatus(
  state: DesktopBrowserState,
  walkItem: WorkItem | null,
) {
  const handoff = state.attention?.handoff;
  const applicationCheck = useBrowserApplicationCheck(state);
  const application = applicationCheck.current;
  const signingIn =
    walkItem?.kind === "site" &&
    !application &&
    (!handoff || (handoff.source && walkItem.taskIds.includes(handoff.id)))
      ? walkItem
      : null;
  const checkKey = JSON.stringify([state.activeTabId, handoff?.id]);
  const [check, setCheck] = useState<{
    key: string;
    message: string | null;
  } | null>(null);
  const checkingNow =
    application?.pending ||
    handoff?.checkingSourceId !== undefined ||
    (check?.key === checkKey && !check.message);
  const checkMessage = check?.key === checkKey ? check.message : null;
  useEffect(() => {
    setCheck((current) => (current?.key === checkKey ? current : null));
  }, [checkKey]);
  return {
    handoff,
    applicationCheck,
    application,
    signingIn,
    checkKey,
    checkingNow,
    checkMessage,
    setCheck,
  };
}

export function useBrowserMinimize({
  shown,
  state,
  active,
  status,
  hasUnresolvedAttention,
  command,
}: {
  shown: boolean;
  state: DesktopBrowserState;
  active: BrowserTab | undefined;
  status: ReturnType<typeof useBrowserHandoffStatus>;
  hasUnresolvedAttention: boolean | undefined;
  command: BrowserCommand;
}) {
  const { handoff, signingIn, checkingNow, application } = status;
  const paused = state.automationPaused;
  const handoffOpenedUrlRef = useRef<{
    taskId: number;
    tabId: unknown;
    url: string;
  } | null>(null);
  useEffect(() => {
    if (!shown || !handoff || handoff.source) {
      handoffOpenedUrlRef.current = null;
      return;
    }
    const url = active?.url ?? "";
    if (!url || url === "about:blank") return;
    if (handoffOpenedUrlRef.current?.taskId !== handoff.id) {
      handoffOpenedUrlRef.current = {
        taskId: handoff.id,
        tabId: active?.id,
        url,
      };
    }
  }, [shown, handoff, active?.id, active?.url]);
  const minimize = useCallback(() => {
    const opened = handoffOpenedUrlRef.current;
    const navigated = Boolean(
      handoff &&
      !handoff.source &&
      !signingIn &&
      !checkingNow &&
      !application &&
      hasUnresolvedAttention !== false &&
      opened &&
      opened.taskId === handoff.id &&
      active?.id === opened.tabId &&
      active?.url &&
      active.url !== "about:blank" &&
      active.url !== opened.url,
    );
    const taskId = navigated ? handoff!.id : null;
    void (async () => {
      if (taskId !== null && paused) {
        await command({ type: "resume", preserveHeldTabs: true });
      }
      await command({ type: "minimize" });
      if (taskId !== null) {
        await window.nestor?.needsYou
          ?.run("check_need", { id: taskId })
          .catch(() => undefined);
      }
    })();
  }, [
    command,
    handoff,
    signingIn,
    checkingNow,
    application,
    hasUnresolvedAttention,
    active?.id,
    active?.url,
    paused,
  ]);
  return minimize;
}

async function findUnboundBrowserTask(
  tasks: typeof window.nestor.needsYou,
  active: BrowserTab | undefined,
) {
  // Older browser notices have no task binding. Never check every form
  // on one host, or the only open task on an unrelated site.
  const kinds = ["sign_in", "captcha", "mfa", "other"] as const;
  const pages = await Promise.all(
    kinds.map((kind) => tasks.run("list_needs_you", { kind, limit: 50 })),
  );
  const origin = active && URL.parse(active.url)?.origin;
  const matches = pages
    .flatMap((page) => page.rows)
    .filter(
      (task) =>
        !task.blockedUrl &&
        task.kind !== "question" &&
        origin &&
        [task.pageUrl, task.source?.url, task.scope.siteOrigin].some(
          (url) => url && URL.parse(url)?.origin === origin,
        ),
    );
  const match = matches[0];
  if (!match || matches.length !== 1 || pages.some((page) => page.nextCursor))
    return undefined;
  return { id: match.id, source: !!match.source };
}

export function createBrowserHandoffCheck({
  state,
  status,
  active,
  setMessage,
  command,
}: {
  state: DesktopBrowserState;
  status: ReturnType<typeof useBrowserHandoffStatus>;
  active: BrowserTab | undefined;
  setMessage: (message: string | null) => void;
  command: BrowserCommand;
}) {
  const { checkingNow, handoff, applicationCheck, checkKey, setCheck } = status;
  const paused = state.automationPaused;
  async function doneCheckNow() {
    if (checkingNow) return;
    setMessage(null);
    if (handoff?.applicationId && !handoff.source) {
      await applicationCheck.start(() =>
        command({ type: "resume", preserveHeldTabs: true }),
      );
      return;
    }
    const finish = (message: string) =>
      setCheck((current) =>
        current?.key === checkKey ? { key: checkKey, message } : current,
      );
    setCheck({ key: checkKey, message: null });
    try {
      const { needsYou: tasks } = window.nestor;
      let target = handoff;
      if (
        target &&
        paused &&
        !(await command({ type: "resume", preserveHeldTabs: true }))
      ) {
        finish("Nestor couldn’t resume. Try again.");
        return;
      }
      if (!target) {
        target = await findUnboundBrowserTask(tasks, active);
        if (!target) {
          finish(
            "Open the specific step from Needs you so Nestor can check the right page.",
          );
          return;
        }
        if (!(await command({ type: "resume" }))) {
          finish("Nestor couldn’t resume. Try again.");
          return;
        }
      }
      // A bound application reclaims its own tab through checkAccess. The
      // browser-wide Resume command would also release unrelated held forms.
      const { id } = target;
      if (target.source) {
        const started = await tasks.run("retry_need", { id });
        // The IPC acknowledges queueing. The parked tab's notice follows
        // this site's actual result, even across tab changes and Stop.
        if (started && handoff?.source)
          setCheck((current) => (current?.key === checkKey ? null : current));
        else
          finish(
            started
              ? "Check requested. Follow its progress in Find jobs."
              : "This sign-in is no longer waiting.",
          );
        return;
      }
      if (await tasks.run("check_need", { id })) {
        finish("Checked — waiting applications are continuing.");
        return;
      }
      const now = await readBrowserNeed(tasks, id);
      finish(browserCheckOutcome(now));
    } catch (error) {
      finish(
        describeFailure(error, {
          unknownSentence: "Couldn’t check right now. Try again.",
        }).userMessage,
      );
    }
  }

  return doneCheckNow;
}

function browserCheckOutcome(now: Awaited<ReturnType<typeof readBrowserNeed>>) {
  if (!now) return "This step is no longer waiting.";
  if (
    now.checkPending ||
    now.applications.some(
      (app) => app.state === "running" || app.state === "queued",
    )
  ) {
    return "Nestor is checking this application. The step stays open until the site lets it continue.";
  }
  return "This step is still open. Finish it on the page, then check again.";
}

function readBrowserNeed(tasks: typeof window.nestor.needsYou, id: number) {
  return tasks.run("get_need", { id });
}
