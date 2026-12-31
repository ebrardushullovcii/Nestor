import type { AnswerReceipt } from "../progress/answer-receipt";

export type TaskPaneProps = {
  id: number;
  forApplicationId?: number | null;
  pendingProgress?: boolean;
  onPrepared?: ((available: boolean) => void) | undefined;
  onEditing: (editing: boolean) => void;
  onResolved: (id: number, message: string, answer?: AnswerReceipt) => void;
  onMissing?: (id: number) => void;
  onPark?: (id: number, parked: boolean) => Promise<boolean>;
};
