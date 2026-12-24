import { Plus } from "lucide-react";
import type { LiveJobLink } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import { navRowVariants } from "../shell/nav-row";

/** The rounds under a company, upcoming or past. */
export const ROUNDS =
  "grid min-w-0 ml-3 gap-0.5 border-l border-(--surface-panel-border) pl-2";

/** Below them: one more for the same job. */
export function AddRound(props: {
  job: LiveJobLink;
  add: (job: LiveJobLink) => void;
}) {
  return (
    <button
      type="button"
      className={cn(navRowVariants(), "flex items-center gap-1.5 text-primary")}
      onClick={() => props.add(props.job)}
    >
      <Plus className="size-3.5" />
      Add round
    </button>
  );
}
