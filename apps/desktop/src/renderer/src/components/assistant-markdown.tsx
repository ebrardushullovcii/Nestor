import {
  createElement,
  memo,
  type ComponentType,
  type ReactElement,
} from "react";
import {
  markdownContent,
  markdownLayout,
  type CodeBlock,
  type MarkdownEnding,
} from "./markdown-content";

// Parsing is the cost. Skip it whenever a parent re-renders with the same text.
export const AssistantMarkdown = memo(function AssistantMarkdown({
  content,
  ending,
  codeBox: CodeBox,
}: {
  content: string;
  /** Being written, or cut off: what is still open looks finished already. */
  ending?: MarkdownEnding | undefined;
  /** Draws the code instead of the plain box. */
  codeBox?: ComponentType<CodeBlock>;
}) {
  let key = 0;
  const blocks = markdownContent<ReactElement>(
    content,
    (tag, look, children) =>
      createElement(
        tag,
        {
          key: key++,
          ...(typeof look === "string" ? { className: look } : look),
        },
        children.length ? children : undefined,
      ),
    {
      ending,
      codeBox: CodeBox && ((code) => <CodeBox key={key++} {...code} />),
    },
  );
  return (
    <div className={markdownLayout} data-assistant-markdown="true">
      {blocks}
    </div>
  );
});
