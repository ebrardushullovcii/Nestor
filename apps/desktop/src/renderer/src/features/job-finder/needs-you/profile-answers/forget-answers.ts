import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, SetStateAction } from "react";
import type { ListSelection } from "../../lists";
import { NO_SELECTION } from "../../lists";
import { plural } from "../../shared/triage-format";
import type { useNeedsTaskPage } from "../task/use-needs-task-page";

export function createForgetAnswers({
  text,
  selection,
  list,
  setActiveId,
  setSelection,
  setEditing,
  showToast,
}: {
  text: string;
  selection: ListSelection;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  setActiveId: Dispatch<SetStateAction<number | null>>;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  setEditing: Dispatch<SetStateAction<boolean>>;
  showToast: (toast: ToastInput) => void;
}) {
  async function forget(ids: number[], everything = false) {
    const { forgotten } = await window.nestor.needsYou.run(
      "forget_form_answers",
      everything ? { filter: { text }, except: [...selection.ids] } : { ids },
    );
    const gone = new Set(ids);
    list.removeRows((id) => gone.has(id));
    setActiveId(null);
    setSelection(NO_SELECTION);
    setEditing(false);
    showToast({
      title: `Forgot ${plural(forgotten, "saved answer", "saved answers")}`,
      tone: "success",
    });
    void list.refresh();
  }
  return { forget };
}
