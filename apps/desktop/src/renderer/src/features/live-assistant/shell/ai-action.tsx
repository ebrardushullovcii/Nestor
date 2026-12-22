import { Sparkles } from "lucide-react";
import { Button } from "@renderer/components/ui/button";

/** Asks the AI for one piece of prep or review, with one line on what it uses. */
export function AiAction(props: {
  label: string;
  /** The label once there is a result to replace. */
  again: string;
  note: string;
  ready?: boolean;
  pending: boolean;
  done: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const { ready = true, pending } = props;
  return (
    <div className="grid min-w-0 justify-items-start gap-1.5">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!ready || props.disabled || pending}
        pending={pending}
        onClick={props.onClick}
      >
        <Sparkles />
        {props.done ? props.again : props.label}
      </Button>
      <p className="text-xs leading-5 text-foreground-soft">
        {ready ? props.note : "Set up an AI model in Settings first."}
      </p>
    </div>
  );
}
