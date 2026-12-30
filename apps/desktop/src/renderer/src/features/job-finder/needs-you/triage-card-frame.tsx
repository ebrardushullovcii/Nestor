import { Checkbox } from "@renderer/components/ui/checkbox";
import { type MouseEvent, type ReactNode } from "react";

export function Bucket(props: {
  title: string;
  description: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section aria-label={props.title} className="grid gap-5">
      <header className="grid gap-1">
        <h2 className="text-lg font-medium">
          {props.title}{" "}
          <span className="text-foreground-muted tabular-nums">
            {props.count.toLocaleString()}
          </span>
        </h2>
        <p className="text-(length:--text-small) text-foreground-soft">
          {props.description}
        </p>
      </header>
      <div className="grid gap-5">{props.children}</div>
    </section>
  );
}

export const CARD_CLASS =
  "grid min-w-0 gap-4 surface-panel-shell rounded-(--radius-panel) border border-(--surface-panel-border) p-5";

export function SelectBox(props: {
  label: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Checkbox
      aria-label={`Select ${props.label}`}
      checked={props.checked}
      className="translate-y-1"
      onCheckedChange={(value) => props.onChange(value === true)}
    />
  );
}

/** Ignore a double click that would otherwise activate a replacement card. */
export function holdWhileSettling(settling?: (event: MouseEvent) => boolean) {
  return (event: MouseEvent) => {
    if (!settling || !(event.target as HTMLElement).closest("button")) return;
    if (!settling(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
