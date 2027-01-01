import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { describeRedactions } from "../../shared/notices/handoff-text";
import { useToast } from "@renderer/components/ui/toast";
import { openUrlInJobFinderBrowser } from "../../shared/navigation/open-outside-links";
import { cn } from "@renderer/lib/cn";
import { splitAnswerSheetItems, splitAnswerSheetRow } from "../record/answer-sheet";

const HANDOFF_URL = /https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]]/gu;

/** A long address as its site and a short path, for a link's text. */
function shortUrlLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./u, "");
    const path = parsed.pathname.replace(/\/+$/u, "");
    if (!path) return host;
    const first = path.split("/").filter(Boolean)[0] ?? "";
    const more = path.split("/").filter(Boolean).length > 1 || parsed.search;
    return `${host}/${first}${more ? "/…" : ""}`;
  } catch {
    return url.length > 48 ? `${url.slice(0, 45)}…` : url;
  }
}

/** Prose with each web address drawn as a short, clickable link. */
function TextWithLinks(props: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of props.text.matchAll(HANDOFF_URL)) {
    const url = match[0];
    const at = match.index ?? 0;
    if (at > last) parts.push(props.text.slice(last, at));
    parts.push(
      <button
        className="inline p-0 text-left font-medium text-foreground underline decoration-current/40 underline-offset-2 hover:decoration-current"
        data-handoff-link
        key={`${at}:${url}`}
        onClick={() => openUrlInJobFinderBrowser(url)}
        title={url}
        type="button"
      >
        {shortUrlLabel(url)}
      </button>,
    );
    last = at + url.length;
  }
  if (last < props.text.length) parts.push(props.text.slice(last));
  return <>{parts}</>;
}

/**
 * A recorded handoff, laid out to scan: its instructions with short links,
 * then any "Answer sheet:" it carries as one item per line with a copy
 * button. Only the presentation changes; every word recorded is shown.
 */
export function HandoffText(props: { text: string }) {
  const { showToast } = useToast();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    setExpanded(false);
  }, [props.text]);
  const renderClamped = (text: string) => {
    const clean = describeRedactions(text);
    const long = clean.length > 260;
    return (
      <span className="grid min-w-0 gap-1">
        <span
          className={cn(
            "min-w-0 wrap-anywhere",
            long && !expanded && "line-clamp-3",
          )}
        >
          <TextWithLinks text={clean} />
        </span>
        {long ? (
          <button
            className="inline-flex min-h-6 w-fit items-center text-xs font-medium text-(--link) underline underline-offset-2 hover:text-(--link-hover) focus-ring"
            onClick={() => setExpanded((open) => !open)}
            type="button"
          >
            {expanded ? "Show less" : "Show full instructions"}
          </button>
        ) : null}
      </span>
    );
  };
  const marker = /answer sheet:\s*/iu.exec(props.text);
  if (!marker) return renderClamped(props.text);
  const lead = props.text.slice(0, marker.index).trim();
  const rest = props.text.slice(marker.index + marker[0].length);
  // The sheet runs to the first sentence end that is not inside an address.
  const end = /\.\s+(?=[A-Z])|\.$/u.exec(rest);
  const sheet = (end ? rest.slice(0, end.index) : rest).trim();
  const after = end ? rest.slice(end.index + 1).trim() : "";
  const items = splitAnswerSheetItems(sheet);
  return (
    <span className="grid min-w-0 gap-2" data-handoff-text>
      {lead ? renderClamped(lead) : null}
      <span className="grid min-w-0 gap-1" data-handoff-answer-sheet>
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">Answer sheet</span>
          <Button
            onClick={() => {
              void Promise.resolve()
                .then(() => navigator.clipboard.writeText(items.join("\n")))
                .then(
                  () => showToast({ title: "Answer sheet copied" }),
                  () =>
                    showToast({
                      title: "Couldn’t copy the answer sheet",
                      tone: "warning",
                    }),
                );
            }}
            size="xs"
            type="button"
            variant="ghost"
          >
            Copy answers
          </Button>
        </span>
        <dl
          className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-l-2 border-(--surface-panel-border) pl-3"
          data-handoff-answer-rows
        >
          {items.map((item, index) => {
            const row = splitAnswerSheetRow(describeRedactions(item));
            return (
              <div
                className="col-span-full grid min-w-0 grid-cols-subgrid items-baseline border-b border-(--surface-panel-border)/60 py-1 last:border-b-0"
                key={`${index}:${item}`}
              >
                {row.answer === null ? (
                  <dd className="col-span-full min-w-0 wrap-anywhere text-foreground-soft">
                    <TextWithLinks text={row.question} />
                  </dd>
                ) : (
                  <>
                    <dt className="min-w-0 wrap-anywhere text-foreground-soft">
                      <TextWithLinks text={row.question} />
                    </dt>
                    <dd className="min-w-0 max-w-64 wrap-anywhere text-right font-medium text-foreground">
                      <TextWithLinks text={row.answer} />
                    </dd>
                  </>
                )}
              </div>
            );
          })}
        </dl>
      </span>
      {after ? (
        <span className="min-w-0 wrap-anywhere text-foreground-soft">
          <TextWithLinks text={describeRedactions(after)} />
        </span>
      ) : null}
    </span>
  );
}
