import * as React from "react";
import { cn } from "@renderer/lib/cn";
import { Label } from "./label";

function Field({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "grid min-w-0 content-start gap-(--gap-field) h-full",
        className,
      )}
      {...props}
    />
  );
}

function FieldLabel({
  className,
  ...props
}: React.ComponentProps<typeof Label>) {
  return (
    <Label
      className={cn(
        "text-(length:--text-field-label) font-medium tracking-(--tracking-label) text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export { Field, FieldLabel };
