import type { NeedsYouTriageItem } from "@nestor/contracts";
import type { MouseEvent, ReactNode } from "react";

export type WriteCardProps = {
  item: NeedsYouTriageItem;
  relatedReview?: ReactNode;
  busy: boolean;
  selected: boolean;
  onSelect: (on: boolean) => void;
  onAnswer: (
    answer: string,
    applicationIds: number[],
    draftRevision?: number,
  ) => Promise<boolean>;
  onSkip: () => void;
  /** Keep applying without this answer and never ask it again. */
  onDecline?: () => void;
  /** Takes the card for a one-click answer, else its answer field. */
  inputRef?: (element: HTMLElement | null) => void;
  /** True for a pointer click that arrived while the cards were moving. */
  settling?: (event: MouseEvent) => boolean;
};
