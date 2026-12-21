import { cn } from "@renderer/lib/utils";
import { Loader2Icon } from "lucide-react";

function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      role="status"
      aria-label="Loading"
      // Sized to the text it sits in.
      className={cn("size-[1em] shrink-0 animate-spin", className)}
      {...props}
    />
  );
}

export { Spinner };
