import type { NeedsYouAnswerGroup } from "@nestor/contracts";
import type { MouseEvent, ReactNode } from "react";
import type { ScopedAnswer } from "../shared-answers/scoped-answer";

export type AnswerCardProps = {
  group: NeedsYouAnswerGroup;
  relatedReview?: ReactNode;
  busy: boolean;
  selected: boolean;
  inputRef: (element: HTMLElement | null) => void;
  onSelect: (on: boolean) => void;
  onSave: (answer: ScopedAnswer) => Promise<boolean>;
  onSkip: () => void;
  /** Keep applying without this answer and never ask it again. */
  onDecline?: () => void;
  /** True for a pointer click that arrived while the cards were moving. */
  settling?: (event: MouseEvent) => boolean;
};
