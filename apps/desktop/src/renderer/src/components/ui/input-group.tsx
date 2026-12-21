import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@renderer/lib/utils";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { Textarea } from "@renderer/components/ui/textarea";

/**
 * shadcn's input group in Nestor's field style: the same border, fill and
 * focus halo as `Input`. `composer` is the question box: a larger radius,
 * controls inset by 6px and buttons sitting on the bottom line.
 */
const inputGroupVariants = cva(
  [
    "group/input-group relative flex w-full min-w-0 items-center rounded-(--radius-field) border border-(--field-border) bg-(--field) transition-[border-color,box-shadow] outline-none hover:border-(--field-border-hover)",
    // Variants based on alignment.
    "has-[>[data-align=inline-start]]:[&>input]:pl-2",
    "has-[>[data-align=inline-end]]:[&>input]:pr-2",
    "has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>[data-align=block-start]]:[&>input]:pb-3",
    "has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-end]]:[&>input]:pt-3",
    // Focus: the field's own border and halo.
    "has-[[data-slot=input-group-control]:focus-visible]:border-(--field-focus-border) has-[[data-slot=input-group-control]:focus-visible]:shadow-(--field-focus-shadow)",
    // Error state.
    "has-[[data-slot][aria-invalid=true]]:border-destructive",
  ],
  {
    variants: {
      size: {
        default: "h-10 has-[>textarea]:h-auto",
        composer:
          "h-auto flex-none items-end gap-1.5 rounded-(--radius-panel) border-(--call-field-border) p-1.5 shadow-xs popup-short:p-0.75 has-[>[data-align=inline-end]]:[&>input]:pr-1.5",
      },
    },
    defaultVariants: { size: "default" },
  },
);

function InputGroup({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupVariants>) {
  return (
    <div
      data-slot="input-group"
      data-size={size}
      role="group"
      className={cn(inputGroupVariants({ size }), className)}
      {...props}
    />
  );
}

const inputGroupAddonVariants = cva(
  "flex h-auto cursor-text items-center justify-center gap-2 py-1.5 text-sm font-medium text-muted-foreground select-none group-data-[disabled=true]/input-group:opacity-50 group-data-[size=composer]/input-group:m-0! group-data-[size=composer]/input-group:p-0! [&>kbd]:rounded-(--radius-small) [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        "inline-start":
          "order-first pl-3 has-[>button]:ml-[-0.45rem] has-[>kbd]:ml-[-0.35rem]",
        "inline-end":
          "order-last pr-3 has-[>button]:mr-[-0.45rem] has-[>kbd]:mr-[-0.35rem]",
        "block-start":
          "order-first w-full justify-start px-3 pt-3 group-has-[>input]/input-group:pt-2.5 [.border-b]:pb-3",
        "block-end":
          "order-last w-full justify-start px-3 pb-3 group-has-[>input]/input-group:pb-2.5 [.border-t]:pt-3",
      },
    },
    defaultVariants: {
      align: "inline-start",
    },
  },
);

function InputGroupAddon({
  className,
  align = "inline-start",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      role="group"
      data-slot="input-group-addon"
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button")) {
          return;
        }
        e.currentTarget.parentElement?.querySelector("input")?.focus();
      }}
      {...props}
    />
  );
}

const inputGroupButtonVariants = cva(
  "flex items-center gap-2 text-sm shadow-none data-[variant=primary]:disabled:border-primary-fill data-[variant=primary]:disabled:bg-primary-fill data-[variant=primary]:disabled:text-primary-fill-foreground data-[variant=primary]:disabled:opacity-65 data-[variant=primary]:aria-disabled:border-primary-fill data-[variant=primary]:aria-disabled:bg-primary-fill data-[variant=primary]:aria-disabled:text-primary-fill-foreground",
  {
    variants: {
      size: {
        xs: "h-6 gap-1 rounded-(--radius-small) px-2 has-[>svg]:px-2 [&>svg:not([class*='size-'])]:size-3.5",
        sm: "h-8 gap-1.5 px-2.5 has-[>svg]:px-2.5",
        "icon-xs": "size-6 rounded-(--radius-small) p-0 has-[>svg]:p-0",
        "icon-sm": "size-8 p-0 has-[>svg]:p-0",
      },
    },
    defaultVariants: {
      size: "xs",
    },
  },
);

function InputGroupButton({
  className,
  type = "button",
  variant = "ghost",
  size = "xs",
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size"> &
  VariantProps<typeof inputGroupButtonVariants>) {
  return (
    <Button
      type={type}
      data-size={size}
      variant={variant}
      className={cn(inputGroupButtonVariants({ size }), className)}
      {...props}
    />
  );
}

function InputGroupText({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}

/** The control inside the group: no box of its own, the group draws it. */
const CONTROL_CLASS =
  "min-w-0 flex-1 rounded-none border-0 bg-transparent shadow-none outline-none hover:border-0 focus-visible:bg-transparent focus-visible:shadow-none disabled:bg-transparent group-data-[size=composer]/input-group:h-auto group-data-[size=composer]/input-group:p-1.5 group-data-[size=composer]/input-group:text-(length:--text-small) group-data-[size=composer]/input-group:leading-5";

function InputGroupInput({
  className,
  ...props
}: React.ComponentProps<typeof Input>) {
  return (
    <Input
      data-slot="input-group-control"
      className={cn(
        CONTROL_CLASS,
        className,
      )}
      {...props}
    />
  );
}

function InputGroupTextarea({
  className,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <Textarea
      data-slot="input-group-control"
      className={cn(
        "resize-none py-3",
        CONTROL_CLASS,
        className,
      )}
      {...props}
    />
  );
}

export {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupInput,
  InputGroupTextarea,
};
