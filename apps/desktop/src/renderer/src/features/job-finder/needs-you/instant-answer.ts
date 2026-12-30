import type { NeedsYouTask } from "@nestor/contracts";
export const savesOnClick = (task: Pick<NeedsYouTask, "input" | "options">) =>
  task.input === "boolean" ||
  (task.input === "choice" && task.options.length <= 8);
