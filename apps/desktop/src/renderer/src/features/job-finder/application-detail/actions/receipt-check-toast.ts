import type { ToastInput } from "@renderer/components/ui/toast";

type ReceiptCheckResult = Awaited<
  ReturnType<typeof window.nestor.jobFinder.checkUncertainSend>
>;

export function receiptCheckToast(result: ReceiptCheckResult): ToastInput {
  if (!result.checked) {
    return {
      title: result.summary
        ? "Couldn’t finish the receipt check."
        : "It had already moved on.",
      ...(result.summary ? { description: result.summary } : {}),
      tone: "warning",
    };
  }
  if (result.outcome === "submitted") {
    return {
      title: "Confirmed sent — moved to Applied.",
      ...(result.summary ? { description: result.summary } : {}),
      tone: "success",
    };
  }
  if (result.outcome === "not_submitted") {
    return {
      title: "Confirmed not sent.",
      ...(result.summary ? { description: result.summary } : {}),
      tone: "success",
    };
  }
  return {
    title: "Still uncertain after checking.",
    description:
      result.summary ??
      "Check your email or the employer site, then mark the outcome.",
    tone: "warning",
  };
}
