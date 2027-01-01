import type { createRowUndo } from "../../../shared/row-undo";

export interface AnswerChangeState {
  current: ReturnType<ReturnType<typeof createRowUndo>["begin"]> | null;
}
