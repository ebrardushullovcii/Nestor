import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { failureToast } from "../needs-action-error";
import type { UncertainSendProps } from "./uncertain-send-props";

export function uncertainSendSettlement({
  showToast,
  inFlightRef,
  setSettlingIds,
  props,
  mountedRef,
}: {
  showToast: (toast: ToastInput) => void;
  inFlightRef: RefObject<Set<number>>;
  setSettlingIds: Dispatch<SetStateAction<ReadonlyMap<number, boolean>>>;
  props: Pick<UncertainSendProps, "onSettled" | "onRefresh">;
  mountedRef: RefObject<boolean>;
}) {
  async function settle(id: number, sent: boolean) {
    const resolve =
      window.nestor.jobFinder?.resolveUncertainSend ??
      window.nestor.jobFinder?.reportApplicationSend;
    if (typeof resolve !== "function") {
      showToast({
        title: "Could not update this application right now.",
        tone: "warning",
      });
      return;
    }
    if (inFlightRef.current.has(id)) return;
    inFlightRef.current.add(id);
    setSettlingIds((prev) => new Map(prev).set(id, sent));
    try {
      const done = await resolve({ id, sent });
      if (done) {
        props.onSettled(id);
        // Move focus cleanly to the next unresolved uncertain row instead of
        // dropping focus to document.body after this row leaves the list.
        window.requestAnimationFrame(() => {
          const nextRowButton = document.querySelector<HTMLButtonElement>(
            `[data-uncertain-list] [data-uncertain-application-id]:not([data-uncertain-application-id="${id}"]) button:not([disabled])`,
          );
          nextRowButton?.focus({ preventScroll: true });
        });
        showToast({
          title: sent
            ? "Moved to Applied."
            : "Marked as not sent. Apply won't send it again by itself.",
          tone: "success",
          ...(!sent &&
          typeof window.nestor.jobFinder?.retryApplication === "function"
            ? {
                action: {
                  label: "Apply again",
                  onClick: () => {
                    void window.nestor.jobFinder
                      .retryApplication({ id })
                      .then((queued) => {
                        showToast(
                          queued
                            ? {
                                title: "Queued to apply again.",
                                description:
                                  "Follow its progress in Applications.",
                              }
                            : {
                                title: "Could not queue a fresh attempt.",
                                tone: "warning",
                              },
                        );
                      })
                      .catch((error: unknown) =>
                        showToast(
                          failureToast(error, "retry this application"),
                        ),
                      );
                  },
                },
              }
            : {}),
        });
      } else {
        showToast({
          title:
            "This application had already moved on. Check it in Applications.",
          tone: "warning",
        });
      }
      props.onRefresh();
    } catch (error) {
      showToast(failureToast(error, "update this application"));
    } finally {
      inFlightRef.current.delete(id);
      if (mountedRef.current) {
        setSettlingIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Map(prev);
          next.delete(id);
          return next;
        });
      }
    }
  }
  return { settle };
}
