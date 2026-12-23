import { Sparkles } from "lucide-react";
import { Spinner } from "@renderer/components/ui/spinner";
import { useLiveValue } from "../state/live-store";

/** On the button that answers now. It turns until the answer to a press is there. */
export function AnswerIcon({ className }: { className?: string }) {
  const pressed = useLiveValue((view) => !!view.currentQuestion?.pressed);
  const Icon = pressed ? Spinner : Sparkles;
  return <Icon className={className} />;
}
