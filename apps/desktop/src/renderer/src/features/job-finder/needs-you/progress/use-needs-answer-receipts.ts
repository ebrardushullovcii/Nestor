import type { ToastInput } from "@renderer/components/ui/toast";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { HOLD_MS } from "../../lists/windowing/use-store-list";
import type { NeedsViewProps } from "../needs-view-props";
import type { useNeedsTaskPage } from "../task/use-needs-task-page";
import type { useTriage } from "../workbench/use-triage";
import { useUndoableAction } from "../workbench/use-triage";

export function useNeedsAnswerReceipts({
  list,
  refreshAfterAnswer,
  showToast,
  pending,
  checkingProgress,
  props,
}: {
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  refreshAfterAnswer: () => Promise<void>;
  showToast: (toast: ToastInput) => void;
  pending: ReturnType<typeof useNeedsTaskPage>["pending"];
  checkingProgress: boolean;
  props: NeedsViewProps & { workbench: ReturnType<typeof useTriage> };
}) {
  const undoable = useUndoableAction(list.refresh);
  const refreshAnswer = useCallback(() => {
    void refreshAfterAnswer();
    return list.refresh();
  }, [list.refresh, refreshAfterAnswer]);
  // A success toast in the header must not precede the rows it describes.
  // A slow read must not keep the Undo action away from the person either.
  const receipts = useRef<ToastInput[]>([]);
  const [receiptVersion, setReceiptVersion] = useState(0);
  const mounted = useRef(false);
  const deliver = useCallback(() => {
    for (const receipt of receipts.current.splice(0)) showToast(receipt);
  }, [showToast]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      deliver();
    };
  }, [deliver]);
  const announce = useCallback(
    (receipt: ToastInput) => {
      if (!mounted.current) return showToast(receipt);
      receipts.current.push(receipt);
      setReceiptVersion((value) => value + 1);
    },
    [showToast],
  );
  useLayoutEffect(() => {
    if (!receipts.current.length) return;
    if (!pending && !checkingProgress) return deliver();
    const timer = setTimeout(deliver, HOLD_MS);
    return () => clearTimeout(timer);
  }, [pending, checkingProgress, receiptVersion, deliver]);
  const answerUndoable = useUndoableAction(
    refreshAnswer,
    props.followUp.onUndo,
    announce,
  );
  return { undoable, answerUndoable };
}
