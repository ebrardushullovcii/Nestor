import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import type { MarkdownEnding } from "@renderer/components/markdown-content";
import { CodeBox } from "./code-box";

/** What the AI wrote, wherever Live Assistant shows it. */
export function AnswerMarkdown(props: {
  content: string;
  ending?: MarkdownEnding | undefined;
}) {
  return <AssistantMarkdown {...props} codeBox={CodeBox} />;
}
