import { CARD_CLASS, holdWhileSettling } from "../../workbench/cards/triage-card-frame";
import { useWriteCardDraft } from "./use-write-card-draft";
import { WriteCardActions } from "./write-card-actions";
import { WriteCardHeading } from "./write-card-heading";
import { WriteCardInput } from "./write-card-input";
import type { WriteCardProps } from "./write-card-props";

/** An employer-specific answer, a step to press, or a file to attach. */
export function WriteCard(props: WriteCardProps) {
  const card = useWriteCardDraft({ props });
  const { draft, value, prompt, instant, task, error, save } = card;
  return (
    <article
      aria-label={prompt}
      className={CARD_CLASS}
      data-card-key={`write:${task.id}`}
      data-write-item={task.id}
      onBlur={draft.persist}
      onClickCapture={holdWhileSettling(props.settling)}
      // As on an answer card, a one-click choice takes focus on its card,
      // never on a chip: a second Enter must not answer the next question.
      ref={instant ? props.inputRef : undefined}
      tabIndex={instant ? -1 : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing || instant)
          return;
        const target = event.target as HTMLElement;
        const box = target.tagName === "TEXTAREA";
        if (box ? !(event.metaKey || event.ctrlKey) : event.shiftKey) return;
        if (!["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
        if (!target.closest("[data-inline-answer]")) return;
        event.preventDefault();
        save(value);
      }}
    >
      <WriteCardHeading props={props} card={card} />
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <WriteCardInput props={props} card={card} />
      {draft.status}
      <WriteCardActions props={props} card={card} />
    </article>
  );
}
