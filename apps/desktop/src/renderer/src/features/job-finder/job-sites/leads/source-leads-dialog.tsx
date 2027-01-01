import { Button } from "@renderer/components/ui/button";

import { Dialog } from "@renderer/components/ui/dialog";

import { CheckedOpenings } from "../openings/checked-openings";

import { siteCount } from "./source-lead-types";
import { useSourceLeads } from "./use-source-leads";
import { SourceLeadBrowser } from "./source-lead-browser";
import {
  SourceLeadFooter,
  SourceLeadReceiptDetails,
} from "./source-lead-receipt";

export function SourceLeadsDialog({
  close,
  active,
  inspect,
}: {
  close: () => void;
  active: boolean;
  inspect: () => void;
}) {
  const model = useSourceLeads({ close, active, inspect });
  const {
    comparing,
    receipt,
    dismiss,
    error,
    notice,
    selected,
    opening,
    busy,
    visit,
    perform,
    setNotice,
    previews,
  } = model;
  const { page, setRevision } = model.list;
  const { onlyPicked } = model.picks;
  return (
    <Dialog
      open={active}
      title={
        comparing
          ? "Compare openings"
          : receipt
            ? receipt.added.length
              ? `Added ${siteCount(receipt.added.length)}`
              : "No new sites added"
            : "Find more job sites"
      }
      description={
        comparing
          ? "Save individual jobs to Found for AI scoring. The sites won’t be added to future searches."
          : receipt
            ? receipt.added.length
              ? "These sites are on for future searches. You can search just these sites now."
              : "Your saved sites are unchanged."
            : "Check public openings from sites linked to saved jobs. Previews use no AI. Save individual roles for scoring or add sites to future searches."
      }
      onClose={dismiss}
      size="lg"
      footer={<SourceLeadFooter model={model} close={close} />}
    >
      <div className="grid gap-3 text-sm" data-source-leads>
        {error && (
          <div role="alert" className="flex items-center gap-2">
            {error}
            {!page && !receipt && !onlyPicked && (
              <Button
                variant="soft"
                size="sm"
                onClick={() => setRevision((r) => r + 1)}
              >
                Retry
              </Button>
            )}
          </div>
        )}
        {notice && <p role="status">{notice}</p>}
        {comparing ? (
          <CheckedOpenings
            sites={selected}
            results={previews.results}
            opening={opening}
            busy={busy}
            visit={visit}
            perform={perform}
            setNotice={setNotice}
          />
        ) : receipt ? (
          <SourceLeadReceiptDetails receipt={receipt} />
        ) : (
          <SourceLeadBrowser model={model} />
        )}
      </div>
    </Dialog>
  );
}
