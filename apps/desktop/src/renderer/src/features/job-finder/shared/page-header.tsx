import { type ReactNode } from "react";

import {
  PageHeader,
  type PageHeaderProps,
} from "@renderer/components/page-header";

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
    /** Off where the page's own tab row already draws the line. */
    divider?: boolean;
  },
) {
  const { statusItems, subnav, divider = true, ...headerProps } = props;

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
      {divider ? (
        <div
          aria-hidden="true"
          className="mt-(--gap-page-header-aux) border-b border-(--surface-panel-border)"
          data-page-header-divider
        />
      ) : null}
    </div>
  );
}

export type { PageStatusItem } from "./page-status-line";
