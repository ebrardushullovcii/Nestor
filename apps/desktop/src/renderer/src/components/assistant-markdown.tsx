import { createElement, type ReactElement } from "react";
import { markdownContent, markdownLayout } from "./markdown-content";

export function AssistantMarkdown({ content }: { content: string }) {
  let key = 0;
  const blocks = markdownContent<ReactElement>(
    content,
    (tag, className, children) =>
      createElement(
        tag,
        { key: key++, className },
        children.length ? children : undefined,
      ),
  );
  return (
    <div className={markdownLayout} data-assistant-markdown="true">
      {blocks}
    </div>
  );
}
