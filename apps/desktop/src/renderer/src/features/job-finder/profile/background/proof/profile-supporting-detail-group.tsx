import type { ReactNode } from "react";
import { cn } from "@renderer/lib/cn";
import { ProfileRemoveMenu } from "../records/profile-remove-menu";

export function SupportingDetailGroup(props: {
  children: ReactNode;
  count: number;
  first: boolean;
  id: string;
  title: string;
}) {
  return (
    <section
      aria-labelledby={props.id}
      className={cn(
        "grid gap-3",
        !props.first && "border-t border-(--border-subtle) pt-4",
      )}
    >
      <h3
        className="flex items-baseline gap-2 text-(length:--text-body) font-medium text-foreground"
        id={props.id}
      >
        {props.title}
        <span className="text-(length:--text-small) font-normal text-foreground-soft tabular-nums">
          {props.count}
        </span>
      </h3>
      {props.children}
    </section>
  );
}

export function ProfileSupportingRecordHeader({
  label,
  pending,
  onRemove,
}: {
  label: string;
  pending: boolean;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-(length:--text-field-label) font-medium text-foreground-muted">
        {label}
      </p>
      <ProfileRemoveMenu
        label={`Actions for ${label.toLowerCase()}`}
        pending={pending}
        disabled={pending}
        onRemove={onRemove}
      />
    </div>
  );
}
