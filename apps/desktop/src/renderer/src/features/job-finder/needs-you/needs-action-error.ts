import type { ToastInput } from "@renderer/components/ui/toast";
import { describeFailure } from "../shared/notices/describe-failure";

export function failureToast(error: unknown, action: string): ToastInput {
  const failure = describeFailure(error, { action });
  return {
    title: failure.headline ?? failure.sentence,
    ...(failure.headline ? { description: failure.sentence } : {}),
    tone: "warning",
  };
}
