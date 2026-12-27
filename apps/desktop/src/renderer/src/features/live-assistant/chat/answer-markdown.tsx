import { memo, useEffect, useMemo, useState, type CSSProperties } from "react";
import { AssistantMarkdown } from "@renderer/components/assistant-markdown";
import type {
  MarkdownEnding,
  CodeBlock,
} from "@renderer/components/markdown-content";
import {
  CODE_LOOK,
  codeLines,
  languageName,
  sameLine,
  type CodeLine,
} from "./code-lines";
import { CopyMessage } from "./copy-message";
import { loadColours, loadedColours, partsOfCode } from "./load-colours";

/** What the AI wrote, wherever Live Assistant shows it. */
export function AnswerMarkdown(props: {
  content: string;
  ending?: MarkdownEnding | undefined;
}) {
  return <AssistantMarkdown {...props} codeBox={CodeBox} />;
}

function useColours(language: string) {
  const [colour, set] = useState(loadedColours);
  const wanted = !!language && !colour;
  useEffect(() => {
    let here = true;
    if (wanted) void loadColours().then((next) => here && set(() => next));
    return () => {
      here = false;
    };
  }, [wanted]);
  return colour;
}

/** While code is written only its last line changes; the others stay as drawn. */
const Line = memo(
  function Line({ line: { lead, indent, parts, end } }: { line: CodeLine }) {
    return (
      <span
        className={CODE_LOOK.line}
        style={{ "--code-indent": indent } as CSSProperties}
      >
        {lead ? <span className={CODE_LOOK.lead}>{lead}</span> : null}
        {parts.map(({ text, look }, at) =>
          look ? (
            <span key={at} className={look}>
              {text}
            </span>
          ) : (
            text
          ),
        )}
        {end}
      </span>
    );
  },
  (before, now) => sameLine(before.line, now.line),
);

/** Code in an answer: wrapped, in colours, and copied as the AI wrote it. */
function CodeBox({ content, language }: CodeBlock) {
  const name = languageName(language);
  const colour = useColours(name);
  const lines = useMemo(
    () => codeLines(partsOfCode(content, name.toLowerCase(), colour)),
    [content, name, colour],
  );
  return (
    <div className={CODE_LOOK.box}>
      <div className={CODE_LOOK.head}>
        <span className={CODE_LOOK.language}>{name}</span>
        <CopyMessage text={content} kind="code" />
      </div>
      <pre>
        <code className={CODE_LOOK.code}>
          {lines.map((line, at) => (
            <Line key={at} line={line} />
          ))}
        </code>
      </pre>
    </div>
  );
}
