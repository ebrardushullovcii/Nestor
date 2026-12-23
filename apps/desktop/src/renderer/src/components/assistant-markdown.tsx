import { createElement, memo, type ReactElement } from "react";
import { markdownContent, markdownLayout } from "./markdown-content";

// Parsing is the cost. Skip it whenever a parent re-renders with the same text.
export const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  unfinished,
}: {
  content: string;
  /** Being written, or cut off: what is still open looks finished already. */
  unfinished?: boolean;
}) {
  let key = 0;
  const blocks = markdownContent<ReactElement>(
    content,
    (tag, className, children) =>
      createElement(
        tag,
        { key: key++, className },
        children.length ? children : undefined,
      ),
    unfinished,
  );
  return (
    <div className={markdownLayout} data-assistant-markdown="true">
      {blocks}
    </div>
  );
});
