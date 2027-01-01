import type { NeedsYouDetails, NeedsYouTask } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { TextLink } from "@renderer/components/ui/text-link";
import type { Dispatch, SetStateAction } from "react";
import { CopyButton } from "../../shared/tools/copy-button";
import { handoffText } from "../../shared/notices/handoff-text";
import { CONFIRM_STEP_DONE_ACTION } from "../../shared/navigation/job-finder-browser-handoff-copy";
import type { AnswerReceipt } from "../progress/answer-receipt";
import { OwnBrowserFinish } from "./own-browser-finish";
import type { useWaitingApplication } from "../list/detail/use-waiting-application";

export function TaskBrowserStep({
  task,
  record,
  formUrl,
  busy,
  act,
  openInNestor,
  id,
  onResolved,
  setStatus,
  single,
}: {
  task: NeedsYouTask;
  record: ReturnType<typeof useWaitingApplication>;
  formUrl: string | null;
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  openInNestor: (blocked: boolean) => Promise<void>;
  id: number;
  onResolved: (id: number, message: string, answer?: AnswerReceipt) => void;
  setStatus: Dispatch<SetStateAction<string | null>>;
  single: NeedsYouDetails["applications"][number] | null;
}) {
  return (
    <>
      <BrowserStepHeading task={task} record={record} />
      {task.kind === "captcha" && formUrl ? (
        <div
          className="grid min-w-0 gap-1.5 rounded-(--radius-field) bg-(--surface-well) px-3 py-2.5"
          data-captcha-form-url
        >
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground-soft">
              Employer form URL
            </span>
            <CopyButton
              accessibleName="employer form URL"
              disabled={busy}
              label="Copy"
              size="xs"
              text={formUrl}
              variant="ghost"
            />
          </div>
          <TextLink
            className="min-w-0 break-all text-left text-sm [overflow-wrap:anywhere]"
            data-captcha-form-link={formUrl}
            disabled={busy}
            onClick={() => void act(() => openInNestor(false))}
            title="Open the application in Nestor’s browser"
          >
            {formUrl}
          </TextLink>
        </div>
      ) : task.scope.siteOrigin ? (
        <p className="break-all text-sm">{task.scope.siteOrigin}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          onClick={() => void act(() => openInNestor(false))}
        >
          {task.kind === "other" ? "Open in Nestor" : "Open in browser"}
        </Button>
        <Button
          variant="soft"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              if (await window.nestor.needsYou.run("check_need", { id }))
                onResolved(
                  id,
                  "The browser step is complete. Applications continue.",
                );
              else {
                const now = await window.nestor.needsYou.run("get_need", {
                  id,
                });
                if (!now)
                  onResolved(
                    id,
                    "The browser step is complete. Applications continue.",
                  );
                else
                  setStatus(
                    now.checkPending ||
                      now.applications.some((application) =>
                        ["queued", "running"].includes(application.state),
                      )
                      ? task.kind === "other"
                        ? "Job Finder is checking where the application can continue."
                        : task.kind === "sign_in"
                          ? "Job Finder is checking the application with your browser sign-in. This item stays until access is confirmed."
                          : "Job Finder is checking the application page. This item stays until verification is complete."
                      : "The page is still waiting. Finish the browser step, then check again.",
                  );
              }
            })
          }
        >
          {CONFIRM_STEP_DONE_ACTION}
        </Button>
      </div>
      {single &&
      record &&
      (task.kind === "captcha" || task.kind === "other") &&
      (record.handoffStep ||
        record.reviewCard?.answers.length ||
        record.reviewCard?.letter ||
        record.resumeFilePath ||
        record.reviewCard?.attachments.length) ? (
        <Disclosure summary="Answer sheet and resume">
          <OwnBrowserFinish
            resourcesOnly
            record={record}
            disabled={busy}
            onOpen={() => void act(() => openInNestor(false))}
            onSettle={null}
          />
        </Disclosure>
      ) : null}
    </>
  );
}

function BrowserStepHeading({
  task,
  record,
}: {
  task: NeedsYouTask;
  record: ReturnType<typeof useWaitingApplication>;
}) {
  return (
    <>
      {" "}
      <h2 className="font-medium">
        {task.kind === "sign_in"
          ? "Sign in to continue"
          : task.kind === "captcha"
            ? "Complete the CAPTCHA"
            : task.kind === "other"
              ? "Continue on the site"
              : "Complete verification"}
      </h2>
      {task.prompt.trim() ? (
        <p className="whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]">
          {handoffText(task.prompt, record)}
        </p>
      ) : null}
      {task.kind !== "other" ? (
        <p className="text-sm text-foreground-muted">
          {task.kind === "captcha"
            ? "Open the application in Nestor’s browser to complete the CAPTCHA, then press Check again."
            : "Finish this step in the browser. Waiting applications continue automatically once their pages are accessible."}
        </p>
      ) : null}
    </>
  );
}
