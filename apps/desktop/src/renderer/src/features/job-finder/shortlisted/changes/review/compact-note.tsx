import type { ReactNode } from "react";
import { PopoverButton } from "../../../shared/tools/popover-button";
import { cn } from "@renderer/lib/cn";

type NoteTone = "neutral" | "warning" | "critical";

/**
 * The tone dot. Its wrapper is one line box tall (`h-lh`), so the dot sits on
 * the centre of the first line in a wrapped note without a pixel nudge.
 */
function NoteDot(props: { tone: NoteTone }) {
  if (props.tone === "neutral") return null;
  return (
    <span aria-hidden="true" className="flex h-lh shrink-0 items-center">
      <span
        className={cn(
          "size-1.5 rounded-full",
          props.tone === "critical" ? "bg-destructive" : "bg-(--warning-text)",
        )}
        data-note-dot={props.tone}
      />
    </span>
  );
}

export interface CompactNoteItem {
  id: string;
  /** Two or three words for the button that opens the notes. */
  short: string;
  label?: string | undefined;
  text: string;
  tone?: NoteTone | undefined;
  role?: "status" | undefined;
  dataAttributes?: Record<`data-${string}`, string> | undefined;
  action?: ReactNode | undefined;
  dismiss?: ReactNode | undefined;
}

function noteWords(item: CompactNoteItem) {
  return item.label ? `${item.label} ${item.text}` : item.text;
}

/**
 * The pane's notes as one small button in its toolbar: the most important
 * note in two or three words, and how many more wait. It opens every note in
 * full, with its actions, over the paper instead of in a row above it.
 */
export function CompactNotes(props: { items: readonly CompactNoteItem[] }) {
  const { items } = props;
  const [primary, ...rest] = items;
  if (!primary) return null;
  const tone = primary.tone ?? "neutral";
  return (
    <div className="flex min-w-0 shrink-0" data-resume-note-strip>
      <div
        className="min-w-0"
        data-compact-note
        data-note-tone={tone}
        role={primary.role}
        {...primary.dataAttributes}
      >
        <PopoverButton
          align="end"
          ariaLabel={`${primary.short}. ${
            rest.length
              ? `Show all ${items.length} notes`
              : "Show the full note"
          }`}
          data={{ "data-resume-notes-toggle": "" }}
          height={280}
          label="Notes for this resume"
          panel={
            <ul className="grid gap-3">
              {items.map((item) => (
                <li
                  className="flex items-start gap-2 text-sm text-foreground-soft"
                  data-note-tone={item.tone ?? "neutral"}
                  key={item.id}
                >
                  <NoteDot tone={item.tone ?? "neutral"} />
                  <span className="grid min-w-0 flex-1 justify-items-start gap-1.5">
                    <span className="whitespace-pre-line break-words">
                      {item.label ? (
                        <strong className="block font-medium text-foreground">
                          {item.label}
                        </strong>
                      ) : null}
                      {item.text}
                    </span>
                    {item.action}
                  </span>
                  {item.dismiss}
                </li>
              ))}
            </ul>
          }
          title={items.map((item) => item.label || item.text).join(" · ")}
          width={400}
        >
          <NoteDot tone={tone} />
          {primary.short}
          {rest.length ? (
            <span className="text-foreground-soft">+{rest.length}</span>
          ) : null}
        </PopoverButton>
        <span className="sr-only">{noteWords(primary)}</span>
      </div>
      {/* The other notes stay announced, and findable by their hooks,
          without hidden buttons in the Tab order. */}
      {rest.map((item) => (
        <span
          className="sr-only"
          key={item.id}
          role={item.role}
          {...item.dataAttributes}
        >
          {noteWords(item)}
        </span>
      ))}
    </div>
  );
}
