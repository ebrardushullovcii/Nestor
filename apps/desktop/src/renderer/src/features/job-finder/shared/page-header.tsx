import { type ComponentProps, type ReactNode } from "react";

import {
  PageHeader,
  type PageHeaderProps,
} from "@renderer/components/page-header";
import { cn } from "@renderer/lib/cn";

import { PageStatusLine, type PageStatusItem } from "./page-status-line";

export { PageHeader };

export function PageHeaderStack(
  props: PageHeaderProps & {
    /**
     * Toned items for the status line under the title (ADR 0044). The line
     * is not rendered when the list is empty.
     */
    statusItems?: readonly PageStatusItem[];
    subnav?: ReactNode;
  },
) {
  const { statusItems, subnav, ...headerProps } = props;

  return (
    // min-w-0: in a grid page the description beside the title (one line)
    // must not size the column to its whole text (with larger text it ran
    // the page ~160px past the window).
    <div className="mb-(--gap-page-header-body) min-w-0" data-page-header-stack>
      <PageHeader {...headerProps} />
      {statusItems && statusItems.length > 0 ? (
        <PageStatusLine items={statusItems} />
      ) : null}
      {subnav ? (
        <div className="mt-(--gap-page-header-aux)" data-page-header-subnav>
          {subnav}
        </div>
      ) : null}
      <div
        aria-hidden="true"
        className="mt-(--gap-page-header-aux) border-b border-(--surface-panel-border)"
        data-page-header-divider
      />
    </div>
  );
}

export function PageSubnav({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}
      data-page-subnav
      {...props}
    />
  );
}

export type { PageStatusAction, PageStatusItem } from "./page-status-line";
