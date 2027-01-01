import type { NeedsYouDetails, NeedsYouTask } from "@nestor/contracts";
import { handoffText } from "../../shared/notices/handoff-text";
import { OwnBrowserFinish } from "./own-browser-finish";
import type { useWaitingApplication } from "../list/detail/use-waiting-application";

export function BlockedTaskStep({
  task,
  record,
  busy,
  act,
  openInNestor,
  id,
  single,
  settle,
}: {
  task: NeedsYouTask;
  record: ReturnType<typeof useWaitingApplication>;
  busy: boolean;
  act: (action: () => Promise<void>) => Promise<void>;
  openInNestor: (blocked: boolean) => Promise<void>;
  id: number;
  single: NeedsYouDetails["applications"][number] | null;
  settle: (applicationId: number, sent: boolean) => Promise<void>;
}) {
  return (
    <>
      <h2 className="font-medium">Finish it in your own browser</h2>
      <p className="whitespace-pre-wrap break-words text-sm text-foreground-soft [overflow-wrap:anywhere]">
        {handoffText(task.prompt, record)}
      </p>
      <OwnBrowserFinish
        blockedUrl={task.blockedUrl!}
        disabled={busy}
        onOpen={(browser) =>
          void act(async () => {
            if (browser === "nestor") return openInNestor(true);
            if (!(await window.nestor.needsYou.run("open_need", { id })))
              throw new Error("This job link could not be opened.");
          })
        }
        onSettle={
          single ? (sent) => void act(() => settle(single.id, sent)) : null
        }
        record={single ? record : null}
      />
    </>
  );
}
