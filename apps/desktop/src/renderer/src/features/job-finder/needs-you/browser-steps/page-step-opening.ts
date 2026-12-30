import type { NeedsYouTriageItem } from "@nestor/contracts";
import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, SetStateAction } from "react";
import { describeError } from "../task/task-answer-copy";

export function pageStepOpening({
  setWorking,
  setStatus,
  setOpenedHere,
  task,
  hasForm,
  props,
  setShowResources,
  showToast,
}: {
  setWorking: Dispatch<
    SetStateAction<"sent" | "check" | "open" | "unsent" | null>
  >;
  setStatus: Dispatch<SetStateAction<string | null>>;
  setOpenedHere: Dispatch<SetStateAction<boolean>>;
  task: NeedsYouTriageItem["task"];
  hasForm: boolean;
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
  setShowResources: Dispatch<SetStateAction<boolean>>;
  showToast: (toast: ToastInput) => void;
}) {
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
        if (
          hasForm &&
          ((task.blockedUrl && !inNestor) || props.openInNestor === false)
        )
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
  return { run, openPage };
}
