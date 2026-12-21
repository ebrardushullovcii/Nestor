import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@renderer/lib/utils";

/**
 * shadcn's alert in Nestor's notice styles. `warning` follows C2: a neutral
 * surface with a 2px warning bar and foreground text, never yellow on yellow.
 * `inline` drops the box for a one-line note inside other content.
 */
const alertVariants = cva(
  "relative grid w-full grid-cols-[0_1fr] items-start gap-y-0.5 has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] has-[>svg]:gap-x-3 [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current",
  {
    variants: {
      variant: {
        default:
          "rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) text-foreground *:data-[slot=alert-description]:text-muted-foreground",
        destructive:
          "rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel) text-destructive *:data-[slot=alert-description]:text-destructive **:data-[slot=button]:text-destructive",
        warning:
          "rounded-(--radius-button) border-l-2 border-warning bg-muted/50 text-foreground *:data-[slot=alert-description]:text-foreground",
      },
      size: {
        default: "px-3 py-2 text-sm",
        compact:
          "px-2 py-1.5 text-xs has-[>svg]:grid-cols-[calc(var(--spacing)*3.5)_1fr] has-[>svg]:gap-x-1.5 [&>svg]:size-3.5",
        inline:
          "items-center rounded-none border-0 bg-transparent p-0 shadow-none text-xs has-[>svg]:grid-cols-[calc(var(--spacing)*3.5)_1fr] has-[>svg]:gap-x-1.5 [&>svg]:size-3.5 [&>svg]:translate-y-0",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Alert({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      data-variant={variant}
      // Failures interrupt; anything else is announced politely.
      role={variant === "destructive" ? "alert" : "status"}
      className={cn(alertVariants({ variant, size }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight",
        className,
      )}
      {...props}
    />
  );
}

/** Text and any inline action share one wrapping line; paragraphs stack. */
function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "col-start-2 flex flex-wrap items-center gap-x-1 gap-y-1 [&>p]:basis-full [&_p]:leading-relaxed",
        // An action inside the text reads as part of the sentence.
        "*:data-[slot=button]:h-auto *:data-[slot=button]:p-0 *:data-[slot=button]:[font-size:inherit]",
        className,
      )}
      {...props}
    />
  );
}

export { Alert, AlertTitle, AlertDescription };
