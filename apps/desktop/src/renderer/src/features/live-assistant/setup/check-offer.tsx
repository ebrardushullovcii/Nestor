import type { LiveAssistantSettings } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Problem, useAttempt } from "../shell/attempt";

/** Asked once after an update that added this, because it sends more. */
export function CheckOffer({ settings }: { settings: LiveAssistantSettings }) {
  const { attempt, problem } = useAttempt();
  const { mode, checkUnclear } = settings.questions;
  if (checkUnclear !== "offer" || mode === "manual") return null;
  const answer = (choice: "on" | "off") =>
    void attempt(() =>
      window.nestor.liveAssistant.updateSettings({
        questions: { checkUnclear: choice },
      }),
    );
  return (
    <div className="flex flex-wrap items-center gap-2 text-(length:--text-small) text-foreground-soft">
      <p className="min-w-0">
        Let AI check unclear questions? It sends those words to your AI
        provider.
      </p>
      <Button size="xs" variant="outline" onClick={() => answer("on")}>
        Turn on
      </Button>
      <Button size="xs" variant="ghost" onClick={() => answer("off")}>
        Not now
      </Button>
      <Problem text={problem} />
    </div>
  );
}
