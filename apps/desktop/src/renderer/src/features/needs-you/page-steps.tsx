import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import type {
  DesktopBrowserState,
  NeedsYouPageGroup,
  NeedsYouTriageItem,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { applyFailureLine } from "@renderer/features/applications/apply-failure";
import { CONFIRM_STEP_DONE_ACTION } from "../job-finder/lib/job-finder-browser-handoff-copy";
import { describeError, useWaitingApplication } from "./task-pane";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { OwnBrowserFinish } from "./own-browser-finish";
import { handoffText } from "./handoff-text";
import { siteCheck, useWorkThrough, workThrough } from "./work-through";
import { SelectBox } from "./triage-cards";
import { STEP_TITLE, itemDetailsRoute, plural } from "./triage-format";
import { useClearBrowserReconnectError } from "./use-companion-reconnect-clear";

/** One subscription for the whole Workbench. Page titles, redirects and
 * progress updates leave the cards alone unless a handoff changes. */
export function useOpenPageTasks(enabled: boolean) {
  const [ids, setIds] = useState<ReadonlySet<number> | null>(null);
  useEffect(() => {
    const browser = window.nestor.browser;
    if (!enabled || !browser?.onStateChanged) {
      setIds(null);
      return;
    }
    let revision = -1;
    let live = true;
    const accept = (state: DesktopBrowserState) => {
      if (!live || state.revision < revision) return;
      revision = state.revision;
      const next = new Set<number>();
      for (const tab of state.tabs) {
        if (tab.handoffTaskId) next.add(tab.handoffTaskId);
      }
      setIds((old) =>
        old && old.size === next.size && [...next].every((id) => old.has(id))
          ? old
          : next,
      );
    };
    const stop = browser.onStateChanged(accept);
    void browser.getState().then(accept, () => undefined);
    return () => {
      live = false;
      stop();
    };
  }, [enabled]);
  return ids;
}

/** One employer's (or job site's) page steps, under how much they hold up. */
export function PageGroup(props: {
  openPages: ReadonlySet<number> | null;
  group: NeedsYouPageGroup;
  busy: boolean;
  isOn: (ids: readonly number[]) => boolean;
  onSelect: (ids: readonly number[], on: boolean) => void;
  onPark: (ids: readonly number[]) => void;
  onSkip: (ids: readonly number[]) => void;
  onResolved: (id: number) => void;
}) {
  const { group } = props;
  const antiBot = group.items
    .filter((item) => item.antiBot)
    .map((item) => item.task.id);
  return (
    <section
      aria-label={group.label}
      className="grid gap-4 rounded-(--radius-panel) border border-(--surface-panel-border) p-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-medium">
          {group.waiting
            ? `${plural(group.waiting, "application", "applications")} waiting at ${group.label}`
            : group.label}
        </h3>
        {antiBot.length > 1 ? (
          <Button
            disabled={props.busy}
            onClick={() => props.onPark(antiBot)}
            size="sm"
            variant="ghost"
          >
            Park {antiBot.length} site checks
          </Button>
        ) : null}
      </header>
      <div className="grid gap-4">
        {group.items.map((item) => (
          <PageStep
            openInNestor={props.openPages?.has(item.task.id) ?? null}
            busy={props.busy}
            item={item}
            key={`${item.task.id}:${item.accessCheck ?? "open"}:${item.failedChecks?.length ?? 0}`}
            onPark={() => props.onPark([item.task.id])}
            onResolved={() => props.onResolved(item.task.id)}
            onSelect={(on) => props.onSelect([item.task.id], on)}
            onSkip={() => props.onSkip([item.task.id])}
            selected={props.isOn([item.task.id])}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * Two buttons: open the exact page, then hand it back. A step on a site the
 * person finishes in their own browser says so instead: open it there, then
 * say whether it was sent.
 */
function PageStep(props: {
  openInNestor: boolean | null;
  item: NeedsYouTriageItem;
  busy: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onPark: () => void;
  onSkip: () => void;
  onResolved: () => void;
}) {
  const { task, accessCheck, failedChecks = [] } = props.item;
  const onlyFailures =
    failedChecks.length > 0 && failedChecks.length === props.item.waiting;
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { checks } = useWorkThrough();
  const [working, setWorking] = useState<null | "open" | "check" | "sent" | "unsent">(null);
  const [status, setStatus] = useState<string | null>(null);
  const [openedHere, setOpenedHere] = useState(false);
  const [showResources, setShowResources] = useState(false);
  const [promptExpanded, setPromptExpanded] = useState(false);

  // A stale browser-reconnect error clears once the pinned browser is back.
  useClearBrowserReconnectError(status, setStatus);
  const application = props.item.applications[0];
  const hasForm = Boolean(
    !task.source &&
      application &&
      props.item.waiting === 1 &&
      (task.blockedUrl || task.kind === "captcha" || task.kind === "other"),
  );
  const record = useWaitingApplication(
    showResources && application
      ? { id: application.id, state: task.blockedUrl ? "blocked" : "needs_you" }
      : null,
  );
  const sourceCheck = task.source ? siteCheck(checks, [task.id]) : undefined;
  const checkStatus =
    accessCheck === "queued"
      ? "Page check queued. Nestor will continue when the site lets it through."
      : accessCheck === "checking"
        ? "Nestor is checking this page. You can move on to the next step."
        : null;
  const disabled = props.busy || working !== null;
  const waiting = task.waitingFor ?? application;
  const run = async (
    step: "open" | "check" | "sent" | "unsent",
    work: () => Promise<void>,
  ) => {
    setWorking(step);
    setStatus(null);
    setOpenedHere(false);
    try {
      await work();
    } catch (reason) {
      setStatus(describeError(reason));
    } finally {
      setWorking(null);
    }
  };
  const openPage = (inNestor = false) =>
    run("open", async () => {
      const opened = await window.nestor.needsYou.run("open_need", {
        id: task.id,
        ...(inNestor ? { browser: "nestor" as const } : {}),
      });
      if (opened) {
        if (hasForm && ((task.blockedUrl && !inNestor) || props.openInNestor === false))
          setShowResources(true);
        if (task.blockedUrl && !inNestor)
          setStatus(
            "Opened in your browser. Come back here when you've finished.",
          );
        else setOpenedHere(true);
        return;
      }
      const now = await window.nestor.needsYou.run("get_need", { id: task.id });
      if (!now) {
        props.onResolved();
        showToast({ title: "That step is already done.", tone: "success" });
      } else if (
        now.applications.some((application) =>
          ["queued", "running"].includes(application.state),
        )
      )
        setStatus(
          "Nestor is opening this application now. Press Open page again in a moment.",
        );
      else throw new Error("This page could not be opened. Try again.");
    });
  const checkNow = () =>
    run("check", async () => {
      if (task.source) {
        workThrough.check({
          id: task.id,
          kind: "site",
          siteKind: task.kind === "captcha" ? "captcha" : "sign_in",
          label: task.source.label,
          taskIds: [task.id],
          sources: [{ id: task.source.id, url: task.source.url }],
        });
        return;
      }
      if (await window.nestor.needsYou.run("check_need", { id: task.id })) {
        props.onResolved();
        showToast({
          title: "Done. Applications continue.",
          tone: "success",
        });
        return;
      }
      const now = await window.nestor.needsYou.run("get_need", { id: task.id });
      if (!now) {
        props.onResolved();
        showToast({ title: "Done. Applications continue.", tone: "success" });
      } else if (
        now.checkPending ||
        now.applications.some((application) =>
          ["queued", "running"].includes(application.state),
        )
      )
        setStatus(
          "Nestor is checking the page now. This closes by itself once the site lets it continue.",
        );
      else
        setStatus(
          "The site still needs the step. Finish it on the page, then check again.",
        );
    });
  const reportResult = (sent: boolean) =>
    run(sent ? "sent" : "unsent", async () => {
      const now = await window.nestor.needsYou.run("get_need", { id: task.id });
      if (!now) {
        props.onResolved();
        showToast({ title: "That step is already done.", tone: "success" });
        return;
      }
      if (!now.applications.length)
        throw new Error(
          "No application is waiting on this now. Check it in Applications.",
        );
      if (
        !application ||
        !now.applications.some((row) => row.id === application.id) ||
        !(await window.nestor.jobFinder.reportApplicationSend({
          id: application.id,
          sent,
        }))
      )
        throw new Error(
          "This application had already moved on. Check it in Applications.",
        );
      props.onResolved();
      showToast({
        title: sent
          ? "Moved to Applied."
          : "Marked as not sent. Apply won't send it again by itself.",
        tone: "success",
      });
    });
  const retryCheck = (id: number) =>
    run("check", async () => {
      const queued = await window.nestor.jobFinder.retryApplication({ id });
      if (!queued)
        setStatus(
          "Apply couldn’t restart. Review the application and its resume.",
        );
    });
  const title = onlyFailures
    ? "Page check failed"
    : task.source
      ? task.kind === "captcha"
        ? `Verify ${task.source.label}`
        : `Sign in to ${task.source.label}`
      : task.blockedUrl
        ? "Finish it in your own browser"
        : STEP_TITLE[task.kind];
  return (
    <article
      aria-label={title}
      className="grid min-w-0 gap-3"
      data-page-step={task.id}
    >
      <div className="flex min-w-0 items-start gap-3">
        <SelectBox
          checked={props.selected}
          label={title}
          onChange={props.onSelect}
        />
        <div className="grid min-w-0 flex-1 gap-1">
          <h4 className="font-medium">{title}</h4>
          {!onlyFailures && task.prompt.trim()
            ? (() => {
                const text = handoffText(task.prompt, record);
                const clampable = text.length > 260;
                return (
                  <div className="grid min-w-0 gap-1">
                    <p
                      className={`whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]${clampable && !promptExpanded ? " line-clamp-3" : ""}`}
                    >
                      {text}
                    </p>
                    {clampable ? (
                      <div>
                        <button
                          aria-expanded={promptExpanded}
                          className="inline-flex min-h-6 items-center rounded-(--radius-small) text-xs font-medium text-foreground-soft underline decoration-current/40 underline-offset-2 hover:text-foreground focus-ring"
                          onClick={() => setPromptExpanded((open) => !open)}
                          type="button"
                        >
                          {promptExpanded ? "Show less" : "Show full instructions"}
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })()
            : null}
          {waiting ? (
            <p className="text-(length:--text-small) text-foreground-muted">
              {waiting.title} · {waiting.company}
              {props.item.waiting > 1 ? ` +${props.item.waiting - 1}` : ""}
            </p>
          ) : null}
        </div>
      </div>
      {failedChecks.map(({ id, jobId, reason }) => {
        const failed = props.item.applications.find((row) => row.id === id);
        return (
          <div className="grid gap-2 pl-7" key={id} data-failed-check={id}>
            <p className="break-words text-sm" role="alert">
              {props.item.waiting > 1 && failed
                ? `${failed.title} · ${failed.company} — `
                : ""}
              {applyFailureLine(reason)}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={disabled}
                onClick={() => void retryCheck(id)}
                size="sm"
              >
                Try again
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  void navigate(`/job-finder/applications?jobId=${jobId}`)
                }
              >
                Open in Applications
              </Button>
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2 pl-7">
        {!onlyFailures ? (
          <Button
            disabled={disabled}
            onClick={() => void openPage()}
            size="sm"
          >
            {working === "open"
              ? "Opening…"
              : task.blockedUrl
                ? "Open in my browser"
                : "Open page"}
          </Button>
        ) : null}
        {onlyFailures ? null : task.blockedUrl ? (
          <>
            <Button
              disabled={disabled}
              onClick={() => void openPage(true)}
              size="sm"
              variant="outline"
            >
              Open in Nestor
            </Button>
            {application && props.item.waiting === 1 ? (
              <>
                <Button
                  disabled={disabled}
                  onClick={() => void reportResult(true)}
                  size="sm"
                  variant="outline"
                >
                  {working === "sent" ? "Recording…" : "I sent it"}
                </Button>
                <Button
                  disabled={disabled}
                  onClick={() => void reportResult(false)}
                  size="sm"
                  variant="outline"
                >
                  {working === "unsent" ? "Recording…" : "It didn’t go through"}
                </Button>
              </>
            ) : null}
          </>
        ) : (
          <Button
            disabled={disabled || sourceCheck === "checking" || !!accessCheck}
            onClick={() => void checkNow()}
            size="sm"
            variant="outline"
          >
            {accessCheck === "queued"
              ? "Check queued"
              : working === "check" || sourceCheck === "checking" || accessCheck
                ? "Checking…"
                : CONFIRM_STEP_DONE_ACTION}
          </Button>
        )}
        <Button
          disabled={disabled}
          onClick={props.onPark}
          size="sm"
          variant="ghost"
        >
          Park
        </Button>
        {/* A job site's sign-in is not an application to skip: Park it. */}
        {task.source ? null : (
          <Button
            disabled={disabled}
            onClick={props.onSkip}
            size="sm"
            variant="ghost"
          >
            Skip
          </Button>
        )}
        <Button
          onClick={() => void navigate(itemDetailsRoute(task.id))}
          size="sm"
          variant="ghost"
        >
          Details
          <ArrowRight />
        </Button>
      </div>
      {hasForm ? (
        <Disclosure
          className="pl-7"
          summary="Answer sheet and résumé"
          open={showResources}
          onOpenChange={setShowResources}
        >
          {showResources ? (
            record === null ? (
              <p role="alert" className="text-sm text-foreground-soft">
                Couldn’t load the answers and files. Close and reopen this
                section to try again.
              </p>
            ) : (
              <OwnBrowserFinish
                resourcesOnly
                disabled={disabled}
                record={record}
                onOpen={(browser) => void openPage(browser === "nestor")}
                onSettle={null}
              />
            )
          ) : null}
        </Disclosure>
      ) : null}
      {checkStatus || status || openedHere || sourceCheck === "still" ? (
        <p className="pl-7 text-sm text-foreground-soft" role="status">
          {checkStatus ??
            status ??
            (sourceCheck === "still"
              ? task.kind === "captcha"
                ? "Still can't read it. Open it, finish the security check, then check again."
                : "Still can't read it. Open it, finish signing in, then check again."
              : task.blockedUrl
                ? "Use Nestor to review the page. Finish in your browser, then record the result here."
                : props.openInNestor === false
                  ? task.kind === "captcha"
                    ? "This step is no longer open in Nestor. Reopen the page here to finish the security check."
                    : "This step is no longer open in Nestor. Any sign-in you finished stays kept on this device — you can reopen this page here."
                  : `Opened in Nestor’s browser. Use Hide to keep the form open. Return with the Browser button at the top, then press “${CONFIRM_STEP_DONE_ACTION}”.`)}
        </p>
      ) : null}
    </article>
  );
}
