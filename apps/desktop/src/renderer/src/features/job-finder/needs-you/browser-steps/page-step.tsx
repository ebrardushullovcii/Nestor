import type { NeedsYouTriageItem } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { useState, type Dispatch, type SetStateAction } from "react";
import { useNavigate } from "react-router-dom";
import { applyFailureLine } from "../../shared/notices/apply-failure";
import { CONFIRM_STEP_DONE_ACTION } from "../../shared/navigation/job-finder-browser-handoff-copy";
import { STEP_TITLE } from "../../shared/triage-format";
import type { SiteCheck } from "../../shared/notices/work-through";
import { siteCheck, useWorkThrough } from "../../shared/notices/work-through";
import { PageStepActions } from "./page-step-actions";
import { PageStepHeading } from "./page-step-heading";
import { pageStepOpening } from "./page-step-opening";
import { pageStepReporting } from "./page-step-reporting";

import { useClearBrowserReconnectError } from "./use-companion-reconnect-clear";
import { useWaitingApplication } from "../list/detail/use-waiting-application";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { OwnBrowserFinish } from "./own-browser-finish";

/**
 * Two buttons: open the exact page, then hand it back. A step on a site the
 * person finishes in their own browser says so instead: open it there, then
 * say whether it was sent.
 */
export function PageStep(props: {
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
  const [working, setWorking] = useState<
    null | "open" | "check" | "sent" | "unsent"
  >(null);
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
  const { run, openPage } = pageStepOpening({
    setWorking,
    setStatus,
    setOpenedHere,
    task,
    hasForm,
    props,
    setShowResources,
    showToast,
  });
  const { checkNow, reportResult, retryCheck } = pageStepReporting({
    run,
    task,
    props,
    showToast,
    setStatus,
    application,
  });
  const title = pageStepTitle(task, onlyFailures);
  return (
    <article
      aria-label={title}
      className="grid min-w-0 gap-3"
      data-page-step={task.id}
    >
      <PageStepHeading
        props={props}
        title={title}
        onlyFailures={onlyFailures}
        task={task}
        record={record}
        promptExpanded={promptExpanded}
        setPromptExpanded={setPromptExpanded}
        waiting={waiting}
      />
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
                variant="soft"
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
      <PageStepActions
        onlyFailures={onlyFailures}
        disabled={disabled}
        openPage={openPage}
        working={working}
        task={task}
        application={application}
        props={props}
        reportResult={reportResult}
        sourceCheck={sourceCheck}
        accessCheck={accessCheck}
        checkNow={checkNow}
        navigate={navigate}
      />
      {hasForm ? (
        <PageStepResources
          showResources={showResources}
          setShowResources={setShowResources}
          record={record}
          disabled={disabled}
          openPage={openPage}
        />
      ) : null}
      <PageStepStatus
        {...{
          checkStatus,
          status,
          openedHere,
          sourceCheck,
          task,
          openInNestor: props.openInNestor,
        }}
      />
    </article>
  );
}

function PageStepStatus({
  checkStatus,
  status,
  openedHere,
  sourceCheck,
  task,
  openInNestor,
}: {
  checkStatus: string | null;
  status: string | null;
  openedHere: boolean;
  sourceCheck: SiteCheck | undefined;
  task: NeedsYouTriageItem["task"];
  openInNestor: boolean | null;
}) {
  return checkStatus || status || openedHere || sourceCheck === "still" ? (
    <p className="pl-7 text-sm text-foreground-soft" role="status">
      {checkStatus ??
        status ??
        (sourceCheck === "still"
          ? task.kind === "captcha"
            ? "Still can't read it. Open it, finish the security check, then check again."
            : "Still can't read it. Open it, finish signing in, then check again."
          : task.blockedUrl
            ? "Use Nestor to review the page. Finish in your browser, then record the result here."
            : openInNestor === false
              ? task.kind === "captcha"
                ? "This step is no longer open in Nestor. Reopen the page here to finish the security check."
                : "This step is no longer open in Nestor. Any sign-in you finished stays kept on this device — you can reopen this page here."
              : `Opened in Nestor’s browser. Use Hide to keep the form open. Return with the Browser button at the top, then press “${CONFIRM_STEP_DONE_ACTION}”.`)}
    </p>
  ) : null;
}

function pageStepTitle(
  task: NeedsYouTriageItem["task"],
  onlyFailures: boolean,
) {
  return onlyFailures
    ? "Page check failed"
    : task.source
      ? task.kind === "captcha"
        ? `Verify ${task.source.label}`
        : `Sign in to ${task.source.label}`
      : task.blockedUrl
        ? "Finish it in your own browser"
        : STEP_TITLE[task.kind];
}

function PageStepResources({
  showResources,
  setShowResources,
  record,
  disabled,
  openPage,
}: {
  showResources: boolean;
  setShowResources: Dispatch<SetStateAction<boolean>>;
  record: ReturnType<typeof useWaitingApplication>;
  disabled: boolean;
  openPage: (inNestor?: boolean) => Promise<void>;
}) {
  return (
    <Disclosure
      className="pl-7"
      summary="Answer sheet and resume"
      open={showResources}
      onOpenChange={setShowResources}
    >
      {showResources ? (
        record === null ? (
          <p role="alert" className="text-sm text-foreground-soft">
            Couldn’t load the answers and files. Close and reopen this section
            to try again.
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
  );
}
