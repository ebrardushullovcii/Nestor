import { AnswerCardHeading } from "../../answers/fields/answer-card-heading";
import { AnswerCardInput } from "../../answers/fields/answer-card-input";
import type { AnswerCardProps } from "../../answers/fields/answer-card-props";
import { AnswerCardScope } from "../../answers/fields/answer-card-scope";
import { CARD_CLASS, holdWhileSettling } from "./triage-card-frame";
import { useAnswerCardDraft } from "../../answers/fields/use-answer-card-draft";

/** One click on a short choice saves it: there is nothing else to decide. */
export function AnswerCard(props: AnswerCardProps) {
  const card = useAnswerCardDraft({ props });
  const { draft, value, prompt, instant, group, save } = card;
  return (
    <article
      aria-label={prompt}
      className={CARD_CLASS}
      data-answer-group={group.key}
      data-card-key={group.key}
      onBlur={draft.persist}
      onClickCapture={holdWhileSettling(props.settling)}
      // A one-click choice takes focus on its card, never on a chip: a
      // second Enter must not answer the next question by itself.
      ref={instant ? props.inputRef : undefined}
      tabIndex={instant ? -1 : undefined}
      onKeyDown={(event) => {
        if (
          event.key !== "Enter" ||
          event.shiftKey ||
          event.nativeEvent.isComposing ||
          instant
        )
          return;
        const target = event.target as HTMLElement;
        // Only the answer itself saves on Enter; the Profile field picker
        // and the scope pills keep their own keys.
        if (!target.closest("[data-inline-answer]")) return;
        if (!["INPUT", "SELECT"].includes(target.tagName)) return;
        if (target.getAttribute("role") === "checkbox") return;
        event.preventDefault();
        save(value);
      }}
    >
      <AnswerCardHeading props={props} card={card} />
      <AnswerCardInput props={props} card={card} />
      <AnswerCardScope props={props} card={card} />
      {draft.status}
    </article>
  );
}
