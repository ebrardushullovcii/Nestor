import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import type { NeedsYouPageGroup, NeedsYouTriageItem } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { useToast } from "@renderer/components/ui/toast";
import { describeError } from "./task-pane";
import { siteCheck, useWorkThrough, workThrough } from "./work-through";
import { SelectBox } from "./triage-cards";
import { STEP_TITLE, itemDetailsRoute, plural } from "./triage-format";

/** One employer's (or job site's) page steps, under how much they hold up. */
export function PageGroup(props: {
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
            ? `Blocking ${plural(group.waiting, "queued job", "queued jobs")} at ${group.label}`
            : group.label}
        </h3>
        {antiBot.length ? (
          <Button
            disabled={props.busy}
            onClick={() => props.onPark(antiBot)}
            size="sm"
            variant="ghost"
          >
            Park anti-bot
          </Button>
        ) : null}
      </header>
      <div className="grid gap-4">
        {group.items.map((item) => (
          <PageStep
            busy={props.busy}
            item={item}
            key={item.task.id}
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
  item: NeedsYouTriageItem;
  busy: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onPark: () => void;
  onSkip: () => void;
  onResolved: () => void;
}) {
  const { task } = props.item;
  const { showToast } = useToast();
  const navigate = useNavigate();
  const { checks } = useWorkThrough();
  const [working, setWorking] = useState<null | "open" | "check" | "sent">(
    null,
  );
  const [status, setStatus] = useState<string | null>(null);
  const sourceCheck = task.source ? siteCheck(checks, [task.id]) : undefined;
  const disabled = props.busy || working !== null;
  const run = async (
    step: "open" | "check" | "sent",
    work: () => Promise<void>,
  ) => {
    setWorking(step);
    setStatus(null);
    try {
      await work();
    } catch (reason) {
      setStatus(describeError(reason));
    } finally {
      setWorking(null);
    }
  };
  const openPage = () =>
    run("open", async () => {
      const opened = await window.nestor.needsYou.run("open_need", {
        id: task.id,
      });
      if (opened) {
        setStatus(
          task.blockedUrl
            ? "Opened in your browser. Come back here when you've finished."
            : "Opened in Nestor's browser. Finish the step there, then press Done — check now.",
        );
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
  const markSent = () =>
    run("sent", async () => {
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
      let moved = 0;
      for (const waiting of now.applications)
        if (
          await window.nestor.jobFinder.reportApplicationSend({
            id: waiting.id,
            sent: true,
          })
        )
          moved++;
      if (!moved)
        throw new Error(
          "This application had already moved on. Check it in Applications.",
        );
      props.onResolved();
      showToast({ title: "Moved to Applied.", tone: "success" });
    });
  const title = task.source
    ? `Sign in to ${task.source.label}`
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
          {task.prompt.trim() ? (
            <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]">
              {task.prompt}
            </p>
          ) : null}
          {task.waitingFor ? (
            <p className="text-(length:--text-small) text-foreground-muted">
              {task.waitingFor.title} · {task.waitingFor.company}
              {task.waitingFor.count > 1
                ? ` +${task.waitingFor.count - 1}`
                : ""}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-7">
        <Button disabled={disabled} onClick={() => void openPage()}>
          {working === "open"
            ? "Opening…"
            : task.blockedUrl
              ? "Open in my browser"
              : "Open page"}
        </Button>
        {task.blockedUrl ? (
          <Button
            disabled={disabled}
            onClick={() => void markSent()}
            variant="outline"
          >
            I sent it
          </Button>
        ) : (
          <Button
            disabled={disabled || sourceCheck === "checking"}
            onClick={() => void checkNow()}
            variant="outline"
          >
            {working === "check" || sourceCheck === "checking"
              ? "Checking…"
              : "Done — check now"}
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
      {status || sourceCheck === "still" ? (
        <p className="pl-7 text-sm text-foreground-soft" role="status">
          {status ??
            "Still can't read it. Open it, finish signing in, then check again."}
        </p>
      ) : null}
    </article>
  );
}
