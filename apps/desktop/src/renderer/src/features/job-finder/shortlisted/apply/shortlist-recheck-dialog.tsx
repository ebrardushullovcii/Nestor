import type { RecheckScope } from "./shortlist-retry";
import type { ShortlistRecheck } from "../shortlist-screen-model";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { plural } from "../../lists";

export function ShortlistRecheckDialog({
  recheckConfirm,
  setRecheckConfirm,
  retryResumes,
}: {
  retryResumes: (
    group: "postings",
    options: { scope: RecheckScope },
  ) => Promise<void>;
  recheckConfirm: ShortlistRecheck | null;
  setRecheckConfirm: (value: ShortlistRecheck | null) => void;
}) {
  return (
    <Dialog
      description={
        recheckConfirm
          ? recheckConfirm.excluded > 0
            ? `${plural(recheckConfirm.excluded, "posting")} already checked as closed, location-restricted, or ineligible. Rechecking opens each posting and uses AI calls.`
            : `Rechecking ${plural(recheckConfirm.count, "unverified posting")} opens each posting and uses AI calls.`
          : undefined
      }
      onClose={() => setRecheckConfirm(null)}
      open={recheckConfirm !== null}
      size="sm"
      title={
        recheckConfirm
          ? `Recheck ${plural(recheckConfirm.count, "posting")}?`
          : "Recheck postings?"
      }
    >
      {recheckConfirm ? (
        <div className="grid gap-3">
          <p className="text-sm text-foreground-soft">
            {recheckConfirm.excluded > 0
              ? "Closed and location-restricted listings rarely change. Recheck them only if you updated your Profile or want to verify them again."
              : "Nestor will re-read each posting and write resumes for any that are open."}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              onClick={() => setRecheckConfirm(null)}
              size="sm"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                const targetScope = recheckConfirm.scope;
                setRecheckConfirm(null);
                void retryResumes("postings", { scope: targetScope });
              }}
              size="sm"
              variant="primary"
            >
              {`Confirm recheck (${recheckConfirm.count.toLocaleString()})`}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
