import type { NeedsYouTriageItem } from "@nestor/contracts";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, SetStateAction } from "react";
import { workThrough } from "../../shared/notices/work-through";

export function pageStepReporting({
  run,
  task,
  props,
  showToast,
  setStatus,
  application,
}: {
  run: (
    step: "open" | "check" | "sent" | "unsent",
    work: () => Promise<void>,
  ) => Promise<void>;
  task: NeedsYouTriageItem["task"];
  props: {
    openInNestor: boolean | null;
    item: NeedsYouTriageItem;
    busy: boolean;
    selected: boolean;
    onSelect: (on: boolean) => void;
    onPark: () => void;
    onSkip: () => void;
    onResolved: () => void;
  };
  showToast: (toast: ToastInput) => void;
  setStatus: Dispatch<SetStateAction<string | null>>;
  application: NeedsYouTriageItem["applications"][number] | undefined;
}) {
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
  return { checkNow, reportResult, retryCheck };
}
