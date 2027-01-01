import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { ListSelection } from "../../../lists";
import { NO_SELECTION } from "../../../lists";
import type { AnswerReceipt } from "../../progress/answer-receipt";

export function useNeedsListDetailState() {
  const [activeId, setActiveId] = useState<number | null>(null);
  // A filled form picked from "Ready to send" (its application id). While
  // set, the details pane shows that application, not a Needs you item.
  const [readyId, setReadyId] = useState<number | null>(null);
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const navigateTo = useNavigate();
  const pinned = useRef<number | null>(null);
  // Undo can return to the answered question after automatic advancement.
  // Leave the person where they are once they choose or edit something else.
  const returnToAnswer = useRef<AnswerReceipt | null>(null);
  return {
    activeId,
    setActiveId,
    readyId,
    setReadyId,
    selection,
    setSelection,
    editing,
    setEditing,
    busy,
    setBusy,
    creating,
    setCreating,
    navigateTo,
    pinned,
    returnToAnswer,
  };
}
