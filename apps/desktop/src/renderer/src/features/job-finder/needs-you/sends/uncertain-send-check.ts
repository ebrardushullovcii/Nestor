import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { failureToast } from "../needs-action-error";
import type { UncertainSendProps } from "./uncertain-send-props";

export function uncertainSendCheck({
  showToast,
  inFlightRef,
  setCheckingIds,
  props,
  mountedRef,
  setFindings,
  setCheckedUncertainIds,
}: {
  showToast: (toast: ToastInput) => void;
  inFlightRef: RefObject<Set<number>>;
  setCheckingIds: Dispatch<SetStateAction<ReadonlySet<number>>>;
  props: Pick<UncertainSendProps, "onSettled" | "onRefresh">;
  mountedRef: RefObject<boolean>;
  setFindings: Dispatch<SetStateAction<Readonly<Record<number, string>>>>;
  setCheckedUncertainIds: Dispatch<SetStateAction<ReadonlySet<number>>>;
}) {
  function reportUnfinished(
    summary: string | null | undefined,
    silentToast: boolean | undefined,
  ) {
    if (!silentToast) {
      showToast({
        title: summary
          ? "Couldn’t finish the receipt check."
          : "This application had already moved on. Check it in Applications.",
        ...(summary ? { description: summary } : {}),
        tone: "warning",
      });
    }
    props.onRefresh();
    return summary ? "error" : "skipped";
  }

  async function checkOneWithAi(
    id: number,
    options: { silentToast?: boolean } = {},
  ): Promise<
    "submitted" | "not_submitted" | "uncertain" | "skipped" | "error"
  > {
    const check = window.nestor.jobFinder?.checkUncertainSend;
    if (typeof check !== "function") {
      if (!options.silentToast) {
        showToast({
          title: "Could not check this application right now.",
          tone: "warning",
        });
      }
      return "error";
    }
    if (inFlightRef.current.has(id)) return "skipped";
    inFlightRef.current.add(id);
    setCheckingIds((prev) => new Set(prev).add(id));
    try {
      const result = await check({ id });
      if (!result.checked)
        return reportUnfinished(result.summary, options.silentToast);
      if (
        result.outcome === "submitted" ||
        result.outcome === "not_submitted"
      ) {
        props.onSettled(id);
        if (mountedRef.current) {
          setFindings((prev) => {
            const next = { ...prev };
            delete next[id];
            return next;
          });
          setCheckedUncertainIds((prev) => {
            if (!prev.has(id)) return prev;
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
        }
        if (!options.silentToast) {
          showToast({
            title:
              result.outcome === "submitted"
                ? "Confirmed sent — moved to Applied."
                : "Confirmed not sent.",
            ...(result.summary ? { description: result.summary } : {}),
            tone: "success",
          });
        }
        props.onRefresh();
        return result.outcome;
      }
      if (mountedRef.current) {
        setCheckedUncertainIds((prev) => new Set(prev).add(id));
        if (result.summary) {
          setFindings((prev) => ({ ...prev, [id]: result.summary! }));
        }
      }
      if (!options.silentToast) {
        showToast({
          title: "Still uncertain after checking.",
          description:
            result.summary ??
            "Check your email or the employer site, then mark it below.",
          tone: "warning",
        });
      }
      props.onRefresh();
      return "uncertain";
    } catch (error) {
      if (!options.silentToast) {
        showToast(failureToast(error, "check this application"));
      }
      return "error";
    } finally {
      inFlightRef.current.delete(id);
      if (mountedRef.current) {
        setCheckingIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    }
  }
  return { checkOneWithAi };
}
